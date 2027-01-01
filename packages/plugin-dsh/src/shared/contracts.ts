import type * as acp from '@agentclientprotocol/sdk'
import { z } from 'zod'
import { check } from './check.js'
import { preferenceSchema, type Preferences } from './preferences.js'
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
const configOptions = z
  .array(
    z.union([
      z.strictObject({ configId: id, value: z.string() }),
      z.strictObject({
        configId: id,
        type: z.literal('boolean'),
        value: z.boolean(),
      }),
    ]),
  )
  .refine((list) => new Set(list.map((o) => o.configId)).size === list.length)
  .optional()
const value = z.union([
  z.string(),
  z.boolean(),
  z.number(),
  z.array(z.string()),
])
const schemas = {
  updates: z.union([
    z.strictObject({ action: z.enum(['status', 'check', 'enable', 'disable']) }),
    z.strictObject({
      action: z.literal('install'),
      token: z.uuid(),
      approveBuilds: z.boolean().optional(),
    }),
  ]),
  diagnostics: z.strictObject({
    action: z.enum(['read', 'clear']),
    limit: z.number().int().min(1).max(1000).optional(),
    locale: z.enum(['zh', 'en']).optional(),
  }),
  settings: z.strictObject({}),
  savePreferences: z.strictObject({
    next: preferenceSchema,
    previous: preferenceSchema,
  }),
  menu: session.extend({
    streamId: z.uuid().optional(),
    locale: z.enum(['zh', 'en']).optional(),
    manage: z.boolean().optional(),
    chatLimit: z.number().int().positive().optional(),
    commandRevision: id.nullish(),
  }),
  bind: session.extend({
    agent: z.string().optional(),
    fresh: z.boolean().optional(),
    chat: id.optional(),
    sid: id.optional(),
    mode: mode.optional(),
    configOptions,
  }),
  reconnect: session,
  reset: session.extend({
    disconnect: z.boolean().optional(),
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
  dismissNotice: session.extend({ id, noticeId: id }),
  cancelChild: session.extend({ id, childId: id, cancelKey: id }),
  childEvents: session.extend({ id, childId: id, after }),
  rename: remote
    .extend({ title: z.string().trim().min(1).max(8192) })
    .refine((p) => !!p.id !== !!p.sid),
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
  terminalLogin: session.extend({ agent: id, cwd: id, methodId: id, key: id }),
  loginIO: session.extend({
    agent: id,
    cwd: id,
    loginId: id,
    input: z.string().max(65536).optional(),
    cols: z.number().int().min(20).max(180).optional(),
    cancel: z.boolean().optional(),
  }),
  logout: scope,
  options: remote,
  new: scope.extend({ configOptions }),
  list: scope.extend({ cursor: z.string().nullish() }),
  open: remote.extend({ mode: mode.optional(), configOptions }),
  delete: remote,
}
export type Method = keyof typeof schemas
export type Params<K extends Method> = z.input<(typeof schemas)[K]>
export type Payload<K extends Method> = z.output<(typeof schemas)[K]>
export interface Results {
  updates: import('./updates.js').UpdateState
  diagnostics: {
    file: string | null
    maxEntries: number
    count: number
    entries: import('@acp-switch/log').LogEntry[]
    text: string
    issueUrl: string
  }
  settings: Pick<
    Menu,
    'gateway' | 'gatewayKey' | 'gatewayName' | 'gatewayMode'
  > & {
    agents: Agent[]
    preferences: Preferences
  }
  savePreferences: void
  menu: Menu
  bind: Chat | undefined
  reconnect: void
  reset: void
  command: void
  dismiss: void
  dismissNotice: void
  cancelChild: void
  childEvents: { events: StoredEvent[]; after: number; more: boolean }
  rename: string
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
  terminalLogin: string
  loginIO: {
    output: string
    status: 'running' | 'success' | 'failed' | 'cancelled'
  }
  logout: void
  options: acp.AgentRequestResponsesByMethod['session/options']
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
  check(Object.hasOwn(schemas, method), 'error.unknownOperation')
  const key = method as Method
  return [key, schemas[key].parse(data)] as Call
}
export type Rpc = <K extends Method>(
  method: K,
  payload: Params<K>,
  signal?: AbortSignal,
) => Promise<Results[K]>
