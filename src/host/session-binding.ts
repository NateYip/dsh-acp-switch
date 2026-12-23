import { randomUUID } from 'node:crypto'
import { problem, check } from '../shared/check.js'
import type { Payload } from '../shared/contracts.js'
import { resolve } from 'node:path'
import type { Host, Agent, ExternalRequest } from './dsh.js'
import type { Chat, Answer } from '../shared/events.js'
import type { Service } from '../core/service.js'
export const provider = 'acp-switch'
export const localRoot = (ctx: Host, agent: Agent, locale?: string) => {
  check(
    !ctx.workingDirectory.host(agent.session),
    'error.localOnly',
    {},
    locale,
  )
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
    check(result.agent, 'error.workspace')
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
    check(!this.switching.has(session), 'error.switching')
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
          'error.switchLater',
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
      if (row) check(row.agent === target && row.cwd === cwd, 'error.mismatch')
      const match =
        row ??
        (sid
          ? this.service.db
              .list(cwd)
              .find((c) => c.agent === target && c.sid === sid)
          : null)
      if (match) check(!this.db.occupied(match.id, session), 'error.inUse')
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
        'error.sessionOrCwd',
      )
      check(!this.db.occupied(chosen.id, session), 'error.occupied')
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
      'error.busySession',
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
    let timer: NodeJS.Timeout | undefined
    const arm = () => {
      timer = setTimeout(() => {
        // Once TurnManager owns this request, its idle watchdog enforces liveness.
        if (this.service.busy.get(row.id)?.requestId === requestId) {
          arm()
          return
        }
        controller.abort()
        pending.reject(problem('error.timeout'))
      }, 300000)
    }
    arm()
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
