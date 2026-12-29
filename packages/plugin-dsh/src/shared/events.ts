import type * as acp from '@agentclientprotocol/sdk'
import type { Agent, Reference } from './schemas.js'
import type { MessageKey } from './check.js'
import type { Preferences } from './preferences.js'

export const chatPageSize = 5

export interface Chat {
  id: string
  agent: string
  cwd: string
  sid: string
  title: string | null
  updated: number
  meta: string
}
export interface Binding extends Chat {
  session: string
  previous: string | null
}
export type Input = { text: string; refs?: Reference[] }
export type Part = acp.ContentBlock & {
  name?: string
  start?: number
  end?: number
  uri?: string | null
}
export type TerminalEvent = acp.TerminalOutputResponse & {
  sessionUpdate: 'terminal'
  terminalId: string
  command?: string
  cwd?: string
}
export type TurnChangedFile = {
  path: string
  display: string
  added: number
  deleted: number
  binary?: boolean
  oversized?: boolean
  oldText?: string | null
  newText?: string | null
}
export type TurnChangesEvent = {
  sessionUpdate: 'turn_changes'
  cwd: string
  files: TurnChangedFile[]
  total: number
  added: number
  deleted: number
}
export type Event = { childId?: string } & (
  | acp.SessionUpdate
  | TerminalEvent
  | TurnChangesEvent
  | {
      sessionUpdate: 'notice'
      message: string
      messageKey?: 'error.externalComplete'
    }
  | {
      sessionUpdate: 'user'
      text: string
      prompt_parts: Part[]
      gateway?: boolean
      requestId?: string
    }
  | { sessionUpdate: 'stop'; stopReason: acp.StopReason | 'error' }
  | { sessionUpdate: 'cancelling' }
)
export type LiveNotice = Pick<
  acp.Notice,
  'severity' | 'title' | 'description'
> & {
  id: string
  childId?: string
}
export type Child = {
  id: string
  parent: string
  title?: string | null
  description?: string | null
  state?: string
  reason?: string
  error?: { code: number; message: string }
  cancelKey?: string
  cancelling?: boolean
  cwd?: string | null
  additionalDirectories?: string[] | null
  effectiveAdditionalDirectories?: string[]
  mode?: string | null
  config?: string[]
  booleanConfig?: Record<number, { name: string; value: boolean }>
}
export type StoredEvent = Event & { seq: number }
// Turn IDs address the native timeline. Child logs use the replay cursor,
// which can differ from the durable SQLite event ID after session/load.
export type LiveFrame =
  | { type: 'ready'; streamId: string }
  | { type: 'menu'; session?: string }
  | { type: 'login'; session: string }
  | {
      type: 'activity'
      session: string
      chat: string
      turn?: number
      childSeq?: number
      event: StoredEvent
    }
  | {
      type: 'trim'
      session: string
      turn: number
      seqs: number[]
      latest?: number
    }
export type Publish = (event: Event, seq: number) => void
export type Answer = {
  answer: string
  conversationId: string
  requestId: string
  stopReason: acp.StopReason
}
export type Config = {
  revision: string
  configOptions?: acp.SessionConfigOption[] | null
  modes?: acp.SessionModeState | null
}
export type ActiveConfig = Config & {
  commandRevision: string
  availableCommands: acp.AvailableCommand[]
}
export type AgentSummary = Pick<Agent, 'id' | 'name' | 'registryId'> &
  Partial<Agent>
export interface Preset {
  id: string
  name: string
  url: string
  icon?: string
  bin: string[]
  args: string[]
  env?: Record<string, string>
  runner?: string
  pkg?: string
  local: boolean
  base?: string
  command?: string
  installed?: string
}
export type Proposal = {
  id: string
  query: string
  registryId?: string
  name?: string
  expires: number
}
export type FileItem = {
  path: string
  name: string
  directory?: boolean
  kind?: Reference['kind']
  mime?: string
  start?: number
  end?: number
}
export type FormField = {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array'
  title?: string | null
  description?: string | null
  format?: string | null
  default?: acp.ElicitationContentValue | null
  minLength?: number | null
  maxLength?: number | null
  minimum?: number | null
  maximum?: number | null
  pattern?: string | null
  minItems?: number | null
  maxItems?: number | null
  items?: FieldOptions
} & FieldOptions
export type FieldOptions = {
  enum?: string[] | null
  enumNames?: string[]
  oneOf?: acp.EnumOption[] | null
  anyOf?: acp.EnumOption[] | null
}
export type Form = {
  properties: Record<string, FormField>
  required?: string[] | null
}
export type LocalRequest = (
  acp.ReadTextFileRequest | acp.WriteTextFileRequest | acp.CreateTerminalRequest
) & { method: string }
export type Question = { id: string } & (
  | { kind: 'permission'; params: acp.RequestPermissionRequest }
  | { kind: 'local'; params: LocalRequest }
  | {
      kind: 'elicitation'
      params: {
        message: string
        sessionId?: string | null
        toolCallId?: string | null
      } & (
        | { mode: 'url'; url: string; elicitationId: string }
        | { mode: 'form'; requestedSchema: Form }
      )
    }
)
export type VisibleQuestion = Question & {
  agent: string
  cwd: string
  child?: string
  outsideRoot?: boolean
  sensitiveTarget?: boolean
}
export type GatewayMode = 'environment' | 'off' | 'local'
export type ConnectionState =
  'disconnected' | 'connecting' | 'standby' | 'connected'
export type BusyReason =
  | 'switching'
  | 'cancelling'
  | 'configuring'
  | 'turn'
  | 'dshRunning'
  | 'queued'
  | 'external'
export type Menu = {
  preferences?: Preferences
  agents: AgentSummary[]
  chats?: Chat[]
  hasMoreChats?: boolean
  questions: VisibleQuestion[]
  cwd?: string
  selected?: Binding | null
  // Unlike info (the inspected agent), this always belongs to the composer.
  selectedPromptCapabilities?: acp.PromptCapabilities | null
  info?: acp.InitializeResponse | null
  config: Config | null
  proposal?: Proposal | null
  activeTurn: number | null
  turns: number[]
  turnVersions: Record<number, number>
  gateway?: string
  gatewayKey?: MessageKey
  gatewayName?: string
  gatewayMode: GatewayMode
  active: boolean
  busy: boolean
  busyReason?: BusyReason | null
  queuedCount?: number
  connectionState?: ConnectionState
  dshStatus?: string
  notice?: string | null
  noticeKey?: MessageKey
  notices?: LiveNotice[]
  children?: Child[]
  terminalLoginKey?: string
  commandRevision: string | null
  availableCommands?: acp.AvailableCommand[]
  auth?: acp.AuthStatusResponse | null
}
export type ServiceState = {
  agents: Agent[]
  chats: Chat[]
  questions: VisibleQuestion[]
  busy: string[]
  active: string[]
  info?: acp.InitializeResponse
  session: ActiveConfig | null
  events: StoredEvent[]
  notice?: string
  gateway?: string
}
export type HandoffMark = {
  tail: string[]
  count: number
  turn?: number
  skipInitial?: boolean
  /** First authorized input after an explicit new/load/resume. */
  startInput?: string | null
}
