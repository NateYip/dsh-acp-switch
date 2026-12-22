import type * as acp from '@agentclientprotocol/sdk'
import { z } from 'zod'
import { check } from './check.js'
import { config, draft, input } from './schemas.js'
import type { Agent } from './schemas.js'
import type {
  Answer,
  Chat,
  FileItem,
  Menu,
  Preset,
  ServiceState,
  StoredEvent,
} from './events.js'

const id = z.string().min(1).max(8192)
const mode = z.enum(['auto', 'load', 'resume'])
const after = z.number().int().nonnegative().optional()
const scope = z.object({
  agent: id.nullish(),
  cwd: id.optional(),
  session: id.optional(),
  id: id.optional(),
})
const session = scope.extend({ session: id })
const chat = scope.extend({ id })
const remote = scope.extend({ sid: id.optional() })
const value = z.union([
  z.string(),
  z.boolean(),
  z.number(),
  z.array(z.string()),
])
const schemas = {
  menu: session.extend({
    manage: z.boolean().optional(),
    commandRevision: id.nullish(),
  }),
  bind: session.extend({
    agent: z.string().optional(),
    fresh: z.boolean().optional(),
    chat: id.optional(),
    sid: id.optional(),
    mode: mode.optional(),
  }),
  command: session.extend({
    id,
    commandRevision: id,
    name: id,
    args: z.string(),
    attachments: z
      .array(z.looseObject({ type: z.enum(['file', 'image']) }))
      .optional(),
  }),
  dismiss: session.extend({ proposal: id }),
  complete: session.extend({ prefix: z.string() }),
  reference: session.extend({
    path: id,
    kind: z.enum(['link', 'binary', 'text', 'image', 'audio']).optional(),
    start: z.number().int().positive().optional(),
    end: z.number().int().positive().optional(),
  }),
  follow: session.extend({ path: id }),
  turn: session.extend({ turn: z.number().int(), after }),
  history: chat.extend({ after }),
  config: session
    .extend({
      id,
      revision: id,
      modeId: id.optional(),
      configId: id.optional(),
      value: z.union([z.boolean(), z.string()]).optional(),
    })
    .refine((p) =>
      p.modeId
        ? !p.configId && p.value === undefined
        : !!p.configId && p.value !== undefined,
    ),
  gateway: scope.extend({ action: z.enum(['start', 'stop', 'copy']) }),
  discover: scope,
  addPreset: scope.extend({
    registryId: id,
    command: id,
    args: z.array(z.string()),
  }),
  add: scope.extend(config.shape),
  editAgent: scope.extend(config.shape),
  answer: scope.extend({
    request: id,
    action: z.enum(['accept', 'cancel', 'decline']).optional(),
    content: z.record(z.string(), value).optional(),
    optionId: id.optional(),
  }),
  state: scope.extend({ after }),
  draft: chat.extend({ data: draft.optional() }),
  send: chat.extend({ input }),
  cancel: chat,
  secret: scope.extend({ name: id, value: z.string().optional() }),
  removeAgent: scope,
  forget: chat,
  close: chat,
  disconnect: scope,
  connect: scope,
  login: scope.extend({ methodId: id }),
  logout: scope,
  new: scope,
  list: scope.extend({ cursor: z.string().nullish() }),
  open: remote.extend({ mode: mode.optional() }),
  delete: remote,
}
export type Method = keyof typeof schemas
export type Params<K extends Method> = z.input<(typeof schemas)[K]>
export type Payload<K extends Method> = z.output<(typeof schemas)[K]>
export interface Results {
  menu: Menu
  bind: Chat | undefined
  command: void
  dismiss: void
  complete: FileItem[]
  reference: string
  follow: string | null
  turn: StoredEvent[]
  history: StoredEvent[]
  config: void
  gateway: string | undefined
  discover: Preset[]
  addPreset: Agent
  add: Agent
  editAgent: Agent
  answer: void
  state: ServiceState
  draft: z.output<typeof draft> | null
  send: Answer
  cancel: void
  secret: void
  removeAgent: void
  forget: void
  close: void
  disconnect: void
  connect: acp.InitializeResponse
  login: void
  logout: void
  new: Chat
  list: acp.ListSessionsResponse
  open: Chat
  delete: void
}
export type Call<K extends Method = Method> = {
  [M in K]: [method: M, payload: Payload<M>]
}[K]
export type RpcResult<T> =
  | { ok: true; value: T }
  | {
      ok: false
      error: {
        code: string
        message: string
        details?: Record<string, unknown>
      }
    }
export function parseCall(method: string, data: unknown): Call {
  check(Object.hasOwn(schemas, method), '未知操作')
  const key = method as Method
  return [key, schemas[key].parse(data)] as Call
}
export type Rpc = <K extends Method>(
  method: K,
  payload: Params<K>,
  signal?: AbortSignal,
) => Promise<Results[K]>
