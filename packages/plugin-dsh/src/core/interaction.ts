import { randomUUID } from 'node:crypto'
import {
  RequestError,
  CreateElicitationRequest,
  type CreateElicitationResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk'
import type {
  Question,
  LocalRequest,
  VisibleQuestion,
} from '../shared/events.js'
import type { Payload } from '../shared/contracts.js'
import { check } from '../shared/check.js'
import { formSchema } from './form.js'

type Response = RequestPermissionResponse | CreateElicitationResponse
export type Reply = Omit<Payload<'answer'>, 'request'>
// Only decline routing before dispatch. A failed or cancelled native request
// must never create a second, independently answerable plugin card.
export type InteractionHandler<Q = VisibleQuestion> = (
  question: Q,
  signal: AbortSignal,
) => Promise<Reply> | undefined
type LocalFlags = { outsideRoot?: boolean; sensitiveTarget?: boolean }
interface Pending {
  item: Question
  native?: AbortController
  flags?: LocalFlags
  validate?: ReturnType<typeof formSchema>['validate']
  finish: (value: Response) => void
}
export class Interactions {
  constructor(
    private changed?: () => void,
    private dispatch?: InteractionHandler<Question>,
  ) {}
  pending = new Map<string, Pending>()
  private urls = new Map<
    string,
    { sessionId?: string; timer?: NodeJS.Timeout }
  >()
  get hasUrls() {
    return this.urls.size > 0
  }
  finishUrl(id: string) {
    const entry = this.urls.get(id)
    if (entry) {
      clearTimeout(entry.timer)
      this.urls.delete(id)
    }
    return entry
  }
  items() {
    return [...this.pending.values()]
      .filter((p) => !p.native)
      .map((p) => p.item)
  }
  flagsOf(id: string): LocalFlags | undefined {
    return this.pending.get(id)?.flags
  }
  ask(
    kind: 'permission',
    params: RequestPermissionRequest,
    signal?: AbortSignal,
  ): Promise<RequestPermissionResponse>
  ask(
    kind: 'local',
    params: LocalRequest,
    signal?: AbortSignal,
    flags?: LocalFlags,
  ): Promise<CreateElicitationResponse>
  ask(
    kind: 'elicitation',
    params: CreateElicitationRequest,
    signal?: AbortSignal,
  ): Promise<CreateElicitationResponse>
  ask(
    ...[kind, p, signal, flags]:
      | ['permission', RequestPermissionRequest, AbortSignal?]
      | ['local', LocalRequest, AbortSignal?, LocalFlags?]
      | ['elicitation', CreateElicitationRequest, AbortSignal?]
  ): Promise<Response> {
    const id = randomUUID()
    let item: Question, validate: Pending['validate']
    if (kind === 'permission') item = { id, kind, params: p }
    else if (kind === 'local') item = { id, kind, params: p }
    else {
      const sessionId =
        'sessionId' in p && typeof p.sessionId === 'string'
          ? p.sessionId
          : undefined
      const toolCallId =
        'toolCallId' in p && typeof p.toolCallId === 'string'
          ? p.toolCallId
          : undefined
      if (CreateElicitationRequest.isUrl(p)) {
        let url: URL
        try {
          url = new URL(p.url)
        } catch {
          throw RequestError.invalidParams()
        }
        if (
          !p.elicitationId ||
          /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(p.url) ||
          url.username ||
          url.password ||
          !(
            url.protocol === 'https:' ||
            (url.protocol === 'http:' &&
              ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
          ) ||
          this.urls.has(p.elicitationId)
        )
          throw RequestError.invalidParams()
        this.urls.set(p.elicitationId, { sessionId })
        item = { id, kind, params: { ...p, sessionId, toolCallId } }
      } else if (CreateElicitationRequest.isForm(p)) {
        const result = formSchema(p.requestedSchema)
        validate = result.validate
        item = {
          id,
          kind,
          params: {
            ...p,
            sessionId,
            toolCallId,
            requestedSchema: result.form,
          },
        }
      } else throw RequestError.invalidParams()
    }
    return new Promise((resolve) => {
      const cancel = () => this.cancelItem(id)
      const finish = (v: Response) => {
        signal?.removeEventListener('abort', cancel)
        this.pending.delete(id)
        this.changed?.()
        resolve(v)
      }
      const pending: Pending = { item, flags, validate, finish }
      this.pending.set(id, pending)
      if (signal?.aborted) return cancel()
      signal?.addEventListener('abort', cancel, { once: true })
      if (this.dispatch && item.params.sessionId) {
        const controller = new AbortController()
        pending.native = controller
        try {
          const task = this.dispatch(item, controller.signal)
          if (task) {
            void task
              .then((reply) => {
                if (this.pending.has(id)) this.complete(pending, reply)
              })
              .catch(cancel)
          } else delete pending.native
        } catch {
          return cancel()
        }
      }
      this.changed?.()
    })
  }
  answer(id: string, reply: Reply) {
    const p = this.pending.get(id)
    check(p && !p.native, 'error.expired')
    this.complete(p, reply)
  }
  private cancelItem(id: string) {
    const p = this.pending.get(id)
    if (!p) return
    this.complete(p, { action: 'cancel' })
    p.native?.abort()
  }
  private complete(p: Pending, { action, content, optionId }: Reply) {
    const { item } = p
    if (item.kind === 'permission') {
      if (optionId != null)
        check(
          item.params.options.some((o) => o.optionId === optionId),
          'error.permission',
        )
      p.finish({
        outcome:
          optionId == null
            ? { outcome: 'cancelled' }
            : { outcome: 'selected', optionId },
      })
    } else {
      check(
        action === 'accept' || action === 'decline' || action === 'cancel',
        'error.choice',
      )
      if (action === 'accept' && p.validate) {
        check(p.validate(content), 'error.required')
        p.finish({ action, content })
      } else {
        if (item.kind === 'elicitation' && item.params.mode === 'url') {
          const id = item.params.elicitationId
          const entry = this.urls.get(id)
          if (action !== 'accept') this.finishUrl(id)
          else if (entry) {
            // Completion is optional. Only pin the connection for a bounded
            // time after consent; never expire a still-unanswered question.
            entry.timer = setTimeout(() => {
              this.finishUrl(id)
              this.changed?.()
            }, 15 * 60_000)
            entry.timer.unref()
          }
        }
        p.finish({ action })
      }
    }
  }
  endNativeTurn(root: string, rootOf: (sid: string) => string) {
    for (const [id, p] of this.pending) {
      const sid = p.item.params.sessionId
      if (!sid) continue
      // Local I/O borrows the turn's backend and cannot outlive it. Child
      // permissions and elicitations, including native cards, can.
      if (
        (p.native && sid === root) ||
        (p.item.kind === 'local' && rootOf(sid) === root)
      )
        this.cancelItem(id)
    }
  }
  cancel(sid?: string) {
    for (const [id, entry] of this.urls)
      if (!sid || sid === entry.sessionId) this.finishUrl(id)
    for (const [id, p] of this.pending)
      if (!sid || p.item.params.sessionId === sid) this.cancelItem(id)
  }
}
