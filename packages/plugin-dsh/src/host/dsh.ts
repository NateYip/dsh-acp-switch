import type { Answer, Binding } from '../shared/events.js'
import type { Payload, RpcResult } from '../shared/contracts.js'
import type { Selection } from '../shared/model-options.js'
import type { Suggestions } from '../infrastructure/discovery.js'
import type { Adapter } from './stream-adapter.js'
import type { historyTools } from './history-tools.js'

// Minimal surface shared by DSH 0.3 and 0.4. The plugin is loaded by
// Cordis, so none of the desktop application's modules are imported at runtime.
export type SignalHandler = (
  method: string,
  data: unknown,
  signal: AbortSignal,
  peer?: { principal?: { kind: string } },
) => Promise<RpcResult<unknown>>
export interface Agent {
  id: string
  session: {
    header?: { origin?: string }
    sessionId?: string
    deriveMessages?(): readonly HistoryMessage[]
  }
  status: string
  inbox: { nextTurn: unknown[]; nextStep: unknown[]; clear?(): void }
  cancel?(cause?: unknown, options?: { keepInbox?: boolean }): void
  model: { current(): Selection | undefined; select(s: Selection): void }
}
export interface Attachment {
  name?: string
  bytes: number
  mediaType: string
}
export type Message = {
  id?: string
  source: { kind: string; rpcId?: string }
  content: (
    | { type: 'text'; text: string }
    | { type: 'image' | 'file'; attachment: Attachment }
  )[]
}
export interface Prompt {
  sessionId: string
  requestId: string
  mode: 'queue'
  content: (
    | { type: 'text'; text: string }
    | NonNullable<Payload<'command'>['attachments']>[number]
  )[]
}
interface Hooks {
  'agent/inbox/claimed': { agent: Agent }
  'agent/pre-step': {
    agent: Agent
    turn: number
    modelSelection: Selection
    messages: Message[]
    signal: AbortSignal
  }
  'agent/status': { agent: Agent; status: string }
  'agent/disposed': { agent: Agent }
}
export interface OptionalServices {
  configEditor: ReturnType<
    NonNullable<import('./preferences.js').PreferenceContext['get']>
  >
  pluginManager: import('./updates.js').UpdateManager
  subprocess: import('../infrastructure/acp/terminal-login.js').TerminalProvider
  agentDefaultModel: { currentSelection(): Selection }
  attachments: {
    readImage(
      ref: Attachment,
      signal: AbortSignal,
    ): Promise<{ data: Uint8Array }>
    fileHostPath(ref: Attachment): string | undefined
  }
}
export interface Host {
  webServer: {
    register(route: {
      kind: 'exact'
      path: string
      auth: 'required'
      resource: (
        request: Request,
        peer?: { principal: { kind: string }; signal: AbortSignal },
      ) => Promise<Response>
    }): () => void
  }
  get?<K extends keyof OptionalServices>(
    name: K,
  ): OptionalServices[K] | undefined
  inject(names: ['tools'], apply: (scope: Pick<Host, 'tools'>) => void): void
  llm: { registerAdapter(providers: string[], adapter: Adapter): void }
  tools: {
    register(
      tool:
        | ReturnType<Suggestions['tool']>
        | ReturnType<typeof historyTools>[number],
    ): void
  }
  on<K extends keyof Hooks>(
    event: K,
    fn: (arg: Hooks[K], next: () => Promise<{ kind: string }>) => unknown,
    opts: { global: true },
  ): void
  agents: { get(id: string): Agent | undefined }
  sessionController: {
    resolveAgent(id: string): Promise<{ agent?: Agent }>
    prompt(request: Prompt, signal: AbortSignal): Promise<unknown>
    rename?(request: {
      sessionId: string
      title: string
    }): Promise<{ title: string; seq: number }>
  }
  workingDirectory: {
    host(s: Agent['session']): unknown
    get(s: Agent['session']): string
  }
  connection: { rpc: { handle(path: string, fn: SignalHandler): void } }
  effect(fn: () => () => Promise<void>, name: string): void
}
export type ExternalRequest = PromiseWithResolvers<Answer> & {
  session: string
  requestId: string
  accepted?: boolean
}
export type HistoryContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image' | 'file'; attachment?: { name?: string } }
  | { type: 'tool-call'; id?: string; name?: string }
  | { type: string; [key: string]: unknown }
export type HistoryMessage = {
  id?: string
  toolCallId?: string
  isError?: boolean
  role?: string
  source?: { kind?: string; provider?: string; model?: string }
  content?: string | readonly HistoryContentBlock[]
}
export type Step = {
  row: Binding
  turn: number
  input: Message[]
  signal: AbortSignal
  request?: ExternalRequest
}
export type StreamOptions = {
  sessionId: string
  purpose?: string
  messages?: readonly HistoryMessage[]
}
export type Block = { type: 'text' | 'reasoning'; text: string }
export type StreamEvent =
  | { type: 'block-start'; index: number; blockType: Block['type'] }
  | { type: 'text-delta' | 'reasoning-delta'; index: number; text: string }
  | { type: 'block-end'; index: number; block: Block }
  | { type: 'finish'; reason: { kind: 'max-tokens' | 'stop' } }
