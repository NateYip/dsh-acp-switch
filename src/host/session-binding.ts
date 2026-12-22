import { randomUUID } from 'node:crypto'
import { check } from '../shared/check.js'
import type { Payload } from '../shared/contracts.js'
import { resolve } from 'node:path'
import type { Host, Agent, ExternalRequest } from './dsh.js'
import type { Chat, Answer } from '../shared/events.js'
import type { Service } from '../core/service.js'
export const provider = 'acp-switch'
export const localRoot = (ctx: Host, agent: Agent) => {
  check(!ctx.workingDirectory.host(agent.session), 'ACP 只支持本机工作区')
  return resolve(ctx.workingDirectory.get(agent.session))
}

export class SessionBinding {
  protected external = new Map<string, ExternalRequest>()
  protected connecting = new Map<
    string,
    { target: string; cwd: string; sid?: string }
  >()
  protected switching = new Set<string>()
  constructor(
    readonly ctx: Host,
    readonly service: Service,
  ) {}
  get db() {
    return this.service.db
  }
  current(session: string) {
    return this.db.current(session)
  }
  active(cwd?: string) {
    return this.db.active(cwd)
  }
  route(agent: Agent, row: Chat) {
    const name = this.service.db.agent(row.agent).name
    agent.model.select({ provider, model: 'ACP · ' + name })
  }
  async resolve(session: string) {
    const result = await this.ctx.sessionController.resolveAgent(session)
    check(result.agent, '请先选择 DSH 工作区与会话')
    return result.agent
  }
  async bind({
    session,
    agent: target,
    fresh,
    sid,
    mode,
    chat,
  }: Payload<'bind'>) {
    check(!this.switching.has(session), '正在切换 Agent')
    this.switching.add(session)
    try {
      const agent = await this.resolve(session)
      const prior = this.current(session)
      const idle = () =>
        check(
          ![...this.external.values()].some((r) => r.session === session) &&
            agent.status === 'idle' &&
            !agent.inbox.nextTurn.length &&
            !agent.inbox.nextStep.length &&
            (!prior || !this.service.busy.has(prior.id)),
          '请在当前任务结束后切换',
        )
      idle()
      const original = agent.model.current()
      // Keep the very first native choice, including any explicit effort,
      // across ACP-to-ACP switches and reconnects.
      const saved = prior?.previous && JSON.parse(prior.previous)
      const previous =
        saved?.model && saved.provider !== provider
          ? saved
          : original?.provider !== provider && original?.model
            ? original
            : this.ctx.agentDefaultModel.currentSelection()
      if (!target) {
        if (prior || original?.provider === provider)
          agent.model.select(previous)
        this.db.unbind(session)
        return
      }
      const cwd = localRoot(this.ctx, agent)
      const cached = this.db.cached(session, target, cwd)
      const id = chat || (!sid && !fresh && cached)
      const row = id ? this.service.db.get(id) : null
      if (row)
        check(row.agent === target && row.cwd === cwd, 'Agent 或工作区不匹配')
      const match =
        row ??
        (sid
          ? this.service.db
              .list(cwd)
              .find((c) => c.agent === target && c.sid === sid)
          : null)
      if (match)
        check(
          !this.db.occupied(match.id, session),
          '此 ACP 会话正在其他 DSH 会话中使用',
        )
      this.connecting.set(session, { target, cwd, sid: row?.sid || sid })
      const chosen = await this.service.call(id || sid ? 'open' : 'new', {
        agent: target,
        cwd,
        id: id || undefined,
        sid,
        mode,
      })
      idle()
      check(
        this.ctx.agents.get(session) === agent &&
          localRoot(this.ctx, agent) === cwd,
        '会话或工作目录已变化',
      )
      check(!this.db.occupied(chosen.id, session), '此 ACP 会话已被占用')
      this.route(agent, chosen)
      this.db.bind(session, chosen, previous)
      return chosen
    } finally {
      this.connecting.delete(session)
      this.switching.delete(session)
    }
  }
  async query(row: Chat & { session: string }, text: string) {
    const agent = await this.resolve(row.session)
    check(
      agent.status === 'idle' &&
        this.current(row.session)?.id === row.id &&
        !this.switching.has(row.session) &&
        ![...this.external.values()].some((r) => r.session === row.session),
      '会话忙碌中',
    )
    const requestId = randomUUID()
    const pending = Promise.withResolvers<Answer>()
    const request: ExternalRequest = {
      ...pending,
      session: row.session,
      requestId,
    }
    this.external.set(requestId, request)
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
      if (this.service.busy.get(row.id)?.requestId === requestId)
        this.service.cancel(row)
      pending.reject(new Error('请求超时'))
    }, 300000)
    try {
      this.ctx.sessionController
        .prompt(
          {
            sessionId: row.session,
            requestId,
            content: [{ type: 'text', text }],
            mode: 'queue',
          },
          controller.signal,
        )
        .then(() => {
          request.accepted = true
        }, pending.reject)
      return await pending.promise
    } finally {
      clearTimeout(timer)
      this.external.delete(requestId)
    }
  }
}
