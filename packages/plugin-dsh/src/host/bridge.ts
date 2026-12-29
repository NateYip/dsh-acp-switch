import { randomUUID } from 'node:crypto'
import { problem, check, AcpError, formatMessage } from '../shared/check.js'
import type { Payload } from '../shared/contracts.js'
import { chatPageSize } from '../shared/events.js'
import { Suggestions } from '../infrastructure/discovery.js'
import type { Service } from '../core/service.js'
import type { Host, Step, StreamOptions } from './dsh.js'
import type { LocalCapabilities } from '../infrastructure/acp/local-tools.js'
import { defaults } from '../shared/preferences.js'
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

// Probe each new connection. A sign-in PTY alone cannot run ACP terminals.
function localCapabilities(ctx: Host): LocalCapabilities {
  const caps: LocalCapabilities = {}
  const fs = ctx.get?.('fs')
  if (
    typeof fs?.processPathFromHostPath === 'function' &&
    typeof fs.resolve === 'function'
  ) {
    const readTextFile = typeof fs.readBytes === 'function'
    const writeTextFile = typeof fs.writeText === 'function'
    if (readTextFile || writeTextFile) caps.fs = { readTextFile, writeTextFile }
  }
  if (typeof ctx.get?.('subprocess')?.spawn === 'function') caps.terminal = true
  return caps
}

export class NativeBridge extends SessionBinding {
  readonly references = new References()
  readonly suggestions: Suggestions
  readonly syncSwitchContext: () => boolean
  private steps = new Map<string, Step>()
  private streaming = new Map<string, number>()
  // The native stream has no client translator. Use its composer's last locale.
  private english = new Set<string>()
  locale(session: string) {
    return this.english.has(session) ? 'en' : 'zh'
  }
  get busy() {
    if (
      this.service.busy.size > 0 ||
      this.steps.size > 0 ||
      this.streaming.size > 0 ||
      this.switching.size > 0 ||
      this.connecting.size > 0 ||
      this.external.size > 0
    )
      return true
    for (const link of this.service.links.values()) {
      if (
        link.active.size > 0 ||
        link.creating > 0 ||
        link.questions.pending.size > 0 ||
        !!link.login ||
        link.children.hasActive()
      )
        return true
    }
    return false
  }
  constructor(
    ctx: Host,
    service: Service,
    syncSwitchContext: () => boolean = () => defaults.syncSwitchContext,
    readonly shareToolDetails: () => boolean = () => defaults.shareToolDetails,
  ) {
    super(ctx, service)
    service.requireNativeTurn(() => localCapabilities(ctx))
    this.syncSwitchContext = syncSwitchContext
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
        const locale = this.locale(agent.id)
        check(
          row && modelSelection.provider === provider,
          'error.bindingChanged',
          {},
          locale,
        )
        check(
          localRoot(ctx, agent, locale) === row.cwd,
          'error.cwdChanged',
          {},
          locale,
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
        this.db.changed(agent.id)
        if (status === 'idle') {
          this.steps.delete(agent.id)
          for (const req of this.external.values())
            if (req.session === agent.id && req.accepted)
              req.reject(problem('error.gatewayIncomplete'))
        }
      },
      { global: true },
    )
    ctx.on(
      'agent/disposed',
      ({ agent }) => {
        this.steps.delete(agent.id)
        this.english.delete(agent.id)
        this.references.clear(agent.id)
        this.suggestions.pending.delete(agent.id)
        this.clearTitleSync(agent.id)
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
    check(!this.switching.has(session), 'error.waitSwitch')
    this.switching.add(session)
    try {
      const live = await this.resolve(session)
      const row = this.current(session)
      check(
        row && row.id === id && localRoot(this.ctx, live) === row.cwd,
        'error.sessionCommand',
      )
      const state = this.service
        .link(row.agent, row.cwd, false)
        ?.sessions.get(row.sid)
      check(
        state &&
          state.commandRevision === commandRevision &&
          state.availableCommands.some((c) => c.name === name),
        'error.commandChanged',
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
    if (method === 'reconnect') return this.reconnect(p.session)
    if (method === 'reset') {
      this.steps.delete(p.session)
      this.streaming.delete(p.session)
      this.resetSession(p.session, p.disconnect)
      this.db.changed(p.session)
      return
    }
    if (method === 'childEvents') {
      const row = this.current(p.session)
      check(
        row?.id === p.id &&
          this.service.link(row.agent, row.cwd, false)?.children.get(p.childId)
            ?.root === row.sid,
        'error.childChanged',
      )
      const page = this.db.history(row.id, p.after)
      return {
        events: page.filter(
          (e) =>
            e.childId === p.childId ||
            (e.sessionUpdate === 'subagent_update' &&
              e.sessionId === p.childId),
        ),
        after: page.at(-1)?.seq ?? p.after ?? 0,
        more: page.length === 500,
      }
    }
    if (method === 'cancelChild' || method === 'dismissNotice')
      check(this.current(p.session)?.id === p.id, 'error.sessionChanged')
    if (method === 'command') return this.command(p, signal)
    if (method === 'config') {
      const selected = this.current(p.session)
      check(selected && selected.id === p.id && p.revision, 'error.reselect')
      const live = this.ctx.agents.get(p.session)
      if (live)
        check(localRoot(this.ctx, live) === selected.cwd, 'error.cwdChanged')
      this.ensureIdle(p.session, live, selected, true)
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
      if (p.locale === 'en') this.english.add(p.session)
      else if (p.locale === 'zh') this.english.delete(p.session)
      const selected = this.current(p.session)
      const live = this.ctx.agents.get(p.session)
      const cwd = live
        ? localRoot(this.ctx, live, p.locale)
        : (p.cwd ?? selected?.cwd)
      const agent = p.agent || selected?.agent
      const pending = this.connecting.get(p.session)
      const link = this.service.link(agent, cwd, false)
      // Inspecting a different agent in the settings modal must not change
      // which models the composer shows.
      const selectedLink =
        selected && cwd === selected.cwd
          ? this.service.link(selected.agent, selected.cwd, false)
          : null
      const state = selected && selectedLink?.sessions.get(selected.sid)
      const commandRevision = state?.commandRevision ?? null
      // Re-read the visible prefix on refresh so a new or removed session
      // can't shift an offset and leave a gap or duplicate in the list.
      const limit = p.chatLimit ?? chatPageSize
      const local =
        p.manage && cwd && agent
          ? this.service.db.recentChats(agent, cwd, limit + 1)
          : []
      const turnVersions = this.db.turnVersions(p.session)
      const busyReason = this.busyReasonOf(p.session, live, selected, true)
      const queuedCount =
        (live?.inbox.nextTurn.length ?? 0) + (live?.inbox.nextStep.length ?? 0)
      const connectionState =
        pending && pending.target === agent && pending.cwd === cwd
          ? ('connecting' as const)
          : !link || link.closed
            ? ('disconnected' as const)
            : !link.info || link.creating > 0 || link.replay.size > 0
              ? ('connecting' as const)
              : selected &&
                  selected.agent === agent &&
                  cwd === selected.cwd &&
                  !state
                ? ('standby' as const)
                : ('connected' as const)
      return {
        proposal: this.suggestions.get(p.session),
        activeTurn: this.streaming.get(p.session) ?? null,
        turns: Object.keys(turnVersions).map(Number),
        turnVersions,
        selected: selected ?? null,
        selectedPromptCapabilities:
          selectedLink && !selectedLink.closed
            ? (selectedLink.caps.promptCapabilities ?? null)
            : null,
        cwd,
        agents: this.service.db.agents.map((a) =>
          p.manage ? a : { id: a.id, name: a.name, registryId: a.registryId },
        ),
        info: link?.info,
        auth: p.manage ? link?.auth : null,
        terminalLoginKey: p.manage ? link?.terminalLoginKey : undefined,
        notice: link?.notice,
        noticeKey: link?.noticeKey,
        notices: state?.notices ?? [],
        children:
          selected && state
            ? selectedLink?.children.list(
                selected.sid,
                selectedLink.agent.additionalDirectories,
              )
            : [],
        chats: p.manage ? local.slice(0, limit) : undefined,
        hasMoreChats: local.length > limit,
        gateway: this.service.gateway,
        gatewayKey: this.service.gatewayStatus.key,
        gatewayName: this.service.gatewayStatus.key
          ? this.service.gatewayStatus.name
          : undefined,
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
        busy: busyReason !== null,
        busyReason,
        queuedCount,
        connectionState,
        dshStatus: live?.status,
        questions: [...this.service.links.values()].flatMap((l) =>
          l.questions
            .items()
            .filter((q) => {
              const sid =
                q.params.sessionId && l.children.root(q.params.sessionId)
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
            .map((q) => l.question(q)),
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
        check(linked === p.session, 'error.unbind')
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
      'error.boundOnly',
      {},
      this.locale(session),
    )
    this.steps.delete(session)

    this.streaming.set(session, step.turn)
    this.db.changed(session)
    try {
      yield* streamStep(this, session, step, options.messages)
    } catch (e) {
      if (e instanceof AcpError)
        e.message = formatMessage(e.key, e.params, this.locale(session))
      throw e
    } finally {
      this.streaming.delete(session)
      this.db.changed(session)
    }
  }
}
