import { randomUUID } from 'node:crypto'
import {
  RequestError,
  CreateElicitationRequest,
  type CreateElicitationResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk'
import type { Question, LocalRequest } from '../shared/events.js'
import type { Payload } from '../shared/contracts.js'
import { check } from '../shared/check.js'
import { formSchema } from './form.js'

type Response = RequestPermissionResponse | CreateElicitationResponse
type LocalFlags = { outsideRoot?: boolean; sensitiveTarget?: boolean }
interface Pending {
  item: Question
  flags?: LocalFlags
  validate?: ReturnType<typeof formSchema>['validate']
  finish: (value: Response) => void
}
export class Interactions {
  constructor(private changed?: () => void) {}
  pending = new Map<string, Pending>()
  urls = new Map<string, string | undefined>()
  items() {
    return [...this.pending.values()].map((p) => p.item)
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
        this.urls.set(p.elicitationId, sessionId)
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
      const cancel = () => this.answer(id, { action: 'cancel' })
      const finish = (v: Response) => {
        signal?.removeEventListener('abort', cancel)
        this.pending.delete(id)
        this.changed?.()
        resolve(v)
      }
      this.pending.set(id, { item, flags, validate, finish })
      this.changed?.()
      if (signal?.aborted) cancel()
      else signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  answer(
    id: string,
    { action, content, optionId }: Omit<Payload<'answer'>, 'request'>,
  ) {
    const p = this.pending.get(id)
    check(p, 'error.expired')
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
        if (
          action !== 'accept' &&
          item.kind === 'elicitation' &&
          item.params.mode === 'url'
        )
          this.urls.delete(item.params.elicitationId)
        p.finish({ action })
      }
    }
  }
  cancel(sid?: string) {
    for (const [id, session] of this.urls)
      if (!sid || sid === session) this.urls.delete(id)
    for (const [id, p] of this.pending)
      if (!sid || p.item.params.sessionId === sid)
        this.answer(id, { action: 'cancel' })
  }
}
