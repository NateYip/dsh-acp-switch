import { randomUUID } from 'node:crypto'
import { check } from '../shared/check.js'
import type { Payload } from '../shared/contracts.js'
import { Suggestions } from '../infrastructure/discovery.js'
import type { Service } from '../core/service.js'
import type { Host, Step, StreamOptions } from './dsh.js'
import { Adapter, streamStep } from './stream-adapter.js'
import { SessionBinding, localRoot, provider } from './session-binding.js'
import { References } from './references.js'
import {
  parseCall,
  type Method,
  type Results,
  type Params,
  type Call,
} from '../shared/contracts.js'
export class NativeBridge extends SessionBinding {
  readonly references = new References()
  readonly suggestions: Suggestions
  private steps = new Map<string, Step>()
  private streaming = new Map<string, number>()
  constructor(ctx: Host, service: Service) {
    super(ctx, service)
    this.suggestions = new Suggestions(service.db)
    ctx.llm.registerAdapter([provider], new Adapter(this))
    ctx.on(
      'agent/inbox/claimed',
      ({ agent }) => {
        if (agent.session.header?.origin === 'subagent') return
        const row = this.current(agent.id)
        if (row) this.route(agent, row)
      },
      { global: true },
    )
    ctx.on(
      'agent/pre-step',
      async ({ agent, turn, messages, modelSelection, signal }, next) => {
        const row = this.current(agent.id)
        if (!row && modelSelection.provider !== provider) return next()
        check(
          row && modelSelection.provider === provider,
          'ACP 会话绑定已改变，请重新选择 Agent',
        )
        check(
          localRoot(ctx, agent) === row.cwd,
          '工作目录已变化，请重新选择 Agent',
        )
        const decision = await next()
        if (decision.kind === 'enter') {
          const input = messages.filter((m) => m.source.kind === 'user')
          const request = input
            .map((m) =>
              m.source.rpcId ? this.external.get(m.source.rpcId) : undefined,
            )
            .find(Boolean)
          this.steps.set(agent.id, { row, turn, input, signal, request })
        }
        return decision
      },
      { global: true },
    )
    ctx.on(
      'agent/status',
      ({ agent, status }) => {
        if (status === 'idle') {
          this.steps.delete(agent.id)
          for (const req of this.external.values())
            if (req.session === agent.id && req.accepted)
              req.reject(new Error('DSH 未完成网关请求'))
        }
      },
      { global: true },
    )
    ctx.on(
      'agent/disposed',
      ({ agent }) => {
        this.steps.delete(agent.id)
        this.references.clear(agent.id)
        this.suggestions.pending.delete(agent.id)
      },
      { global: true },
    )
  }
  async command(
    {
      session,
      id,
      commandRevision,
      name,
      args,
      attachments = [],
    }: Payload<'command'>,
    signal: AbortSignal,
  ) {
    check(!this.switching.has(session), '请等待当前切换完成')
    this.switching.add(session)
    try {
      const live = await this.resolve(session)
      const row = this.current(session)
      check(
        row && row.id === id && localRoot(this.ctx, live) === row.cwd,
        '当前 ACP 会话已变化，请重新选择指令',
      )
      const state = this.service
        .link(row.agent, row.cwd, false)
        ?.sessions.get(row.sid)
      check(
        state &&
          state.commandRevision === commandRevision &&
          state.availableCommands.some((c) => c.name === name),
        'Agent 指令已变化，请重新选择',
      )
      // Let DSH admit the real slash text as a user message. This preserves
      // the native queue, history and stop action without executing a local
      // DSH command of the same name or sending a second ACP prompt.
      const text = '/' + name + (args ? ' ' + args : '')
      await this.ctx.sessionController.prompt(
        {
          sessionId: session,
          requestId: randomUUID(),
          mode: 'queue',
          content: [{ type: 'text', text }, ...attachments],
        },
        signal,
      )
    } finally {
      this.switching.delete(session)
    }
  }

  async call<K extends Method>(
    method: K,
    data: Params<K>,
    signal?: AbortSignal,
  ): Promise<Results[K]>
  async call(
    method: Method,
    data: unknown,
    signal = new AbortController().signal,
  ) {
    return this.execute(parseCall(method, data), signal)
  }
  async execute(call: Call, signal: AbortSignal): Promise<Results[Method]> {
    if (
      call[0] === 'reference' ||
      call[0] === 'complete' ||
      call[0] === 'follow'
    )
      return this.references.files(this.current(call[1].session), ...call)
    const [method, p] = call
    if (method === 'dismiss')
      return this.suggestions.dismiss(p.session, p.proposal)

    if (method === 'history') return this.service.db.history(p.id, p.after)
    if (method === 'bind') return this.bind(p)
    if (method === 'command') return this.command(p, signal)
    if (method === 'config') {
      const selected = this.current(p.session)
      check(
        selected && selected.id === p.id && p.revision,
        '当前 ACP 会话已变化，请重新选择',
      )
      const live = this.ctx.agents.get(p.session)
      if (live)
        check(
          localRoot(this.ctx, live) === selected.cwd,
          '工作目录已变化，请重新选择 Agent',
        )
      check(
        !this.switching.has(p.session) &&
          ![...this.external.values()].some((r) => r.session === p.session) &&
          (!live ||
            (live.status === 'idle' &&
              !live.inbox.nextTurn.length &&
              !live.inbox.nextStep.length)),
        '请在当前任务结束后切换',
      )
      this.switching.add(p.session)
      try {
        return await this.service.execute(call)
      } finally {
        this.switching.delete(p.session)
      }
    }
    if (method === 'turn')
      return this.service.db.details(p.session, p.turn, p.after)
    if (method === 'menu') {
      const selected = this.current(p.session)
      const live = this.ctx.agents.get(p.session)
      const cwd = live
        ? this.ctx.workingDirectory.get(live.session)
        : (p.cwd ?? selected?.cwd)
      const agent = p.agent || selected?.agent
      const pending = this.connecting.get(p.session)
      const link = this.service.link(agent, cwd, false)
      // Inspecting a different agent in the settings modal must not change
      // which models the composer shows.
      const state =
        selected && cwd === selected.cwd
          ? this.service
              .link(selected.agent, selected.cwd, false)
              ?.sessions.get(selected.sid)
          : null
      const commandRevision = state?.commandRevision ?? null
      const local = p.manage
        ? this.service.db.list(cwd).filter((c) => c.agent === agent)
        : []
      const turns = this.db.turns(p.session)
      return {
        proposal: this.suggestions.get(p.session),
        activeTurn: this.streaming.get(p.session) ?? null,
        turns,
        selected: selected ?? null,
        cwd,
        agents: this.service.db.agents.map((a) =>
          p.manage ? a : { id: a.id, name: a.name, registryId: a.registryId },
        ),
        info: link?.info,
        auth: p.manage ? link?.auth : null,
        notice: link?.notice,
        chats: p.manage ? local : undefined,
        gateway: this.service.gateway,
        gatewayMode: this.service.gatewayMode,
        active: !!state && selected?.agent === agent,
        commandRevision,
        // The list can contain hundreds of commands. Send it only when this
        // session's version changed, including an explicit [] on disconnect.
        ...(commandRevision === p.commandRevision
          ? {}
          : { availableCommands: state?.availableCommands ?? [] }),
        config: state
          ? {
              revision: state.revision,
              configOptions: state.configOptions,
              modes: state.modes,
            }
          : null,
        busy:
          (live && live.status !== 'idle') ||
          this.switching.has(p.session) ||
          (!!selected && this.service.busy.has(selected.id)),
        questions: [...this.service.links.values()].flatMap((l) =>
          l.questions
            .items()
            .filter((q) => {
              const sid = q.params.sessionId
              if (
                l.cwd === selected?.cwd &&
                l.agent.id === selected?.agent &&
                (!sid || sid === selected.sid)
              )
                return true
              if (
                l.cwd === pending?.cwd &&
                l.agent.id === pending?.target &&
                (!sid ||
                  pending.sid === sid ||
                  (!pending.sid && !l.active.has(sid)))
              )
                return true
              return p.manage && l === link && !sid
            })
            .map((q) => ({ ...q, agent: l.agent.name, cwd: l.cwd })),
        ),
      }
    }
    if (method === 'forget' || method === 'delete' || method === 'close') {
      const linked = this.db.linked(
        p.id,
        p.agent,
        p.cwd,
        'sid' in p ? p.sid : undefined,
      )
      if (linked) {
        check(linked === p.session, '请先解除其他会话的绑定')
        await this.bind({ session: linked })
      }
    }
    return this.service.execute(call)
  }
  async *stream(options: StreamOptions) {
    const session = options.sessionId
    const step = this.steps.get(session)
    check(
      !options.purpose &&
        step &&
        step.input.length &&
        step.row.id === this.current(session)?.id,
      'ACP 仅接收已绑定会话的本轮用户消息',
    )
    this.steps.delete(session)

    this.streaming.set(session, step.turn)
    try {
      yield* streamStep(this, session, step)
    } finally {
      this.streaming.delete(session)
    }
  }
}
