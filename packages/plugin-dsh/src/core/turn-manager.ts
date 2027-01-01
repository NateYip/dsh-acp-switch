import { randomUUID } from 'node:crypto'
import type { Logger, ScopedLogger } from '@acp-switch/log'
import { problem, check, codeOf, messageOf } from '../shared/check.js'
import { prepare } from './content.js'
import type { Chat, Input, Publish, Answer, Event } from '../shared/events.js'
import type { Storage } from '../infrastructure/storage/index.js'
import type { Link, TurnAccess } from '../infrastructure/acp/link.js'
import type { HistoryGrant } from '../infrastructure/acp/session-history.js'
interface Turn {
  requestId?: string
  publish?: Publish
  link?: Link
  started?: boolean
  cancelled?: boolean
  timeout?: boolean
  configuring?: boolean
  interrupt?: AbortController
  grace?: NodeJS.Timeout
}
export class TurnManager {
  readonly busy = new Map<string, Turn>()
  closed = false
  private readonly log?: ScopedLogger
  constructor(
    private db: Storage,
    private getLink: (agent: string, cwd: string) => Link,
    logger?: Logger,
  ) {
    this.log = logger?.child('turn')
  }
  async prompt(
    id: string,
    input: Input,
    gateway = false,
    timeout = 300000,
    publish?: Publish,
    requestId: string = randomUUID(),
    context?: string | HistoryGrant,
    access?: TurnAccess,
  ): Promise<Answer> {
    check(!this.busy.has(id), 'error.busySession')
    const row = this.db.get(id)
    const interrupt = new AbortController()
    const turn: Turn = { requestId, publish, interrupt }
    this.busy.set(id, turn)
    let timer: NodeJS.Timeout | undefined,
      releaseLink: (() => void) | undefined,
      task: Promise<Answer> | undefined,
      settled = false
    const abortable = <T>(promise: Promise<T>): Promise<T> => {
      if (interrupt.signal.aborted) {
        promise.catch(() => {})
        return Promise.reject(problem('error.cancelled'))
      }
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => {
          promise.catch(() => {})
          reject(problem('error.cancelled'))
        }
        interrupt.signal.addEventListener('abort', onAbort, { once: true })
        promise.then(
          (value) => {
            interrupt.signal.removeEventListener('abort', onAbort)
            resolve(value)
          },
          (error) => {
            interrupt.signal.removeEventListener('abort', onAbort)
            reject(error)
          },
        )
      })
    }
    const idleTimeout = Promise.withResolvers<never>()
    // Idle watchdog: reset on any live session update, and pause while waiting
    // on a user approval or elicitation prompt so long tasks never get cut off.
    const arm = () => {
      clearTimeout(timer)
      if (settled || !Number.isFinite(timeout) || timeout <= 0) return
      timer = setTimeout(() => {
        if (settled) return
        if (turn.link?.hasPendingQuestion(row.sid)) {
          arm()
          return
        }
        turn.timeout = true
        this.log?.warn('timeout', 'Turn timed out waiting for agent activity', {
          agent: row.agent,
          timeout,
        })
        this.cancel(row)
        idleTimeout.reject(problem('error.timeout'))
      }, timeout)
    }
    arm()
    try {
      const work = async () => {
        turn.link = this.getLink(row.agent, row.cwd)
        // Include attachment preparation and cancellation grace, even when
        // there is no ACP request in flight yet.
        releaseLink = turn.link.idle?.hold()
        const l = await abortable(turn.link.ready)
        arm()
        let prepared: Awaited<ReturnType<typeof prepare>>
        try {
          prepared = await abortable(
            prepare(row.cwd, input, l.caps.promptCapabilities),
          )
        } catch (error) {
          this.log?.warn('prepare_failed', messageOf(error), {
            agent: l.agent.name,
            code: codeOf(error),
            promptCapabilities: l.caps.promptCapabilities ?? null,
            refKinds: (input.refs ?? []).map((ref) => ref.kind),
          })
          throw error
        }
        const { prompt, event } = prepared
        check(!turn.cancelled, 'error.cancelled')
        await abortable(l.open(row))
        arm()
        check(!turn.cancelled, 'error.cancelled')
        const s = l.sessions.get(row.sid)!
        if (context && typeof context !== 'string')
          check(context.authorized(), 'error.bindingChanged')
        this.db.append(id, { ...event, gateway, requestId })
        if (!gateway) this.db.draft(id, { text: '', refs: [] })
        // Older databases stored the Chinese placeholder instead of null.
        if (!row.title || row.title === '新对话')
          this.db.setTitle(
            id,
            event.prompt_parts
              .map((b) => (b.type === 'text' ? b.text : '@' + b.name))
              .join('')
              .slice(0, 45),
          )
        this.db.touch(id)
        const answer: string[] = (s.collect = [])
        s.publish = publish
        s.onActivity = arm
        if (access)
          s.access = {
            interact: (question, signal) =>
              turn.cancelled &&
              (question.params.sessionId === row.sid ||
                question.kind === 'local')
                ? Promise.resolve({ action: 'cancel' })
                : access.interact(question, signal),
            local: () => {
              check(!turn.cancelled, 'error.cancelled')
              return access.local()
            },
          }
        turn.started = true
        try {
          // A reconnect may have replaced the MCP endpoint. Only use a
          // reference after the actual target has discovered its read tool.
          let prefix: string | undefined
          if (typeof context === 'string') prefix = context
          else if (context) {
            const revision = s.history?.begin(context)
            prefix = context.render(revision)
          }
          const blocks = prefix
            ? [{ type: 'text' as const, text: prefix }, ...prompt]
            : prompt
          const result = await l.request(
            'session/prompt',
            { sessionId: row.sid, prompt: blocks },
            null,
            interrupt.signal,
          )
          const stop = { sessionUpdate: 'stop' as const, ...result }
          const seq = this.db.append(id, stop)
          s.publish?.(stop, seq)
          return {
            answer: answer.join(''),
            conversationId: id,
            requestId,
            stopReason: result.stopReason,
          }
        } finally {
          delete s.access
          if (access)
            l.questions.endNativeTurn(row.sid, (sid) => l.children.root(sid))
          s.history?.end()
          clearTimeout(turn.grace)
          delete s.collect
          delete s.publish
          delete s.onActivity
          delete s.promptId
        }
      }
      task = work()
      return await Promise.race([task, idleTimeout.promise])
    } catch (e) {
      if (!turn.cancelled) {
        this.log?.error('failed', messageOf(e), {
          agent: turn.link?.agent.name ?? row.agent,
          code: codeOf(e),
          started: !!turn.started,
          timeout: !!turn.timeout,
        })
      }
      if (turn.started && !this.closed && !turn.timeout) {
        const event: Event = {
          sessionUpdate: 'stop',
          stopReason: turn.cancelled ? 'cancelled' : 'error',
        }
        const seq = this.db.append(id, event)
        publish?.(event, seq)
        if (turn.cancelled)
          return {
            answer: '',
            conversationId: id,
            requestId,
            stopReason: 'cancelled',
          }
      }
      throw e
    } finally {
      settled = true
      clearTimeout(timer)
      const release = () => {
        releaseLink?.()
        if (this.busy.get(id) !== turn) return
        this.busy.delete(id)
        // A stopped native stream can finish before ACP acknowledges cancel.
        if (!this.closed && turn.cancelled) this.db.changed(this.db.linked(id))
      }
      if (turn.timeout && task)
        task.then(release, () => {
          if (turn.started && !this.closed)
            this.db.append(id, {
              sessionUpdate: 'stop',
              stopReason: 'cancelled',
            })
          release()
        })
      else release()
    }
  }
  cancel(row: Chat, force = false) {
    const t = this.busy.get(row.id)
    if (!t) return
    if (t.configuring) {
      if (!force) return
      this.busy.delete(row.id)
      if (!this.closed) this.db.changed(this.db.linked(row.id))
      return
    }
    if (t.cancelled && !force) return
    const firstCancel = !t.cancelled
    t.cancelled = true
    const l = t.link
    if (l) {
      if (t.started) {
        const session = l.sessions.get(row.sid)
        session?.history?.end()
        if (session?.access)
          l.questions.endNativeTurn(row.sid, (sid) => l.children.root(sid))
      }
      // Descendants stay answerable until their own cancellation or close.
      l.questions.cancel(row.sid)
      l.tools.close(row.sid)
    }
    if (!t.started) {
      t.interrupt?.abort()
      return
    }
    const isolate = () => {
      clearTimeout(t.grace)
      t.grace = undefined
      if (this.busy.get(row.id) !== t) return
      if (t.interrupt && !t.interrupt.signal.aborted) t.interrupt.abort()
      l?.isolate(row.sid)
    }
    if (force) {
      isolate()
      if (this.busy.get(row.id) === t) this.busy.delete(row.id)
      if (!this.closed) this.db.changed(this.db.linked(row.id))
      return
    }
    if (firstCancel) {
      const event: Event = { sessionUpdate: 'cancelling' }
      const seq = this.db.append(row.id, event)
      t.publish?.(event, seq)
    }
    if (!l) return
    t.grace = setTimeout(isolate, t.timeout ? 1000 : 4000)
    t.grace.unref()
    l.conn.agent.notify('session/cancel', { sessionId: row.sid }).catch(isolate)
  }
}
