import type { Answer, Binding } from '../shared/events.js'
import type { Payload, RpcResult } from '../shared/contracts.js'
import type { Selection } from '../shared/model-options.js'
import type { Suggestions } from '../infrastructure/discovery.js'
import type { Adapter } from './stream-adapter.js'
import type { historyTools } from './history-tools.js'
import type { Agent as DshAgent, Inbox } from '@deepseek-ai/dsh-agent'
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { UserQuestionService } from '@deepseek-ai/dsh-user-questions'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { LocalBackend } from '../infrastructure/acp/local-tools.js'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type {
  ContentBlock,
  TextBlock,
  ReasoningBlock,
  StreamChunk,
  FileBlock,
  ImageBlock,
  ToolCallBlock,
} from '@deepseek-ai/dsh-llm/types'
import type {
  MessageRoleMap,
  ModelMessageSource,
} from '@deepseek-ai/dsh-llm/message'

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
  inbox: {
    readonly [K in 'nextTurn' | 'nextStep']: Pick<Inbox[K], 'length'>
  } & Partial<Pick<Inbox, 'clear'>>
  cancel?: DshAgent['cancel']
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
    | TextBlock
    | { type: ImageBlock['type'] | FileBlock['type']; attachment: Attachment }
  )[]
}
export interface Prompt {
  sessionId: string
  requestId: string
  mode: 'queue'
  content: (
    TextBlock | NonNullable<Payload<'command'>['attachments']>[number]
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
  'agent/status': { agent: Agent; status: DshAgent['status'] }
  'agent/disposed': { agent: Agent }
}
export interface OptionalServices {
  approval: Pick<ApprovalService, 'request'> &
    Partial<Pick<ApprovalService, 'overrideOf' | 'config'>>
  userQuestions: Pick<UserQuestionService, 'ask'>
  configEditor: ReturnType<
    NonNullable<import('./preferences.js').PreferenceContext['get']>
  >
  pluginManager: import('./updates.js').UpdateManager
  subprocess: import('../infrastructure/acp/terminal-login.js').TerminalProvider &
    Partial<Pick<SubprocessRuntime, 'spawn'>>
  fs: NonNullable<LocalBackend['fs']>
  sandboxPolicy: Pick<SandboxPolicyService, 'resolve'>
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
// DSH 0.3 and replay projections can omit attachment metadata and expose
// unbranded call IDs. Keep the upstream discriminants, not an open string.
export type HistoryContentBlock =
  | Exclude<ContentBlock, ImageBlock | FileBlock | ToolCallBlock>
  | {
      type: ImageBlock['type'] | FileBlock['type']
      attachment?: { name?: string }
    }
  | (Pick<ToolCallBlock, 'type'> &
      Partial<Pick<ToolCallBlock, 'name' | 'arguments'>> & { id?: string })
export type HistoryMessage = {
  id?: string
  toolCallId?: string
  isError?: MessageRoleMap['tool']['isError']
  role?: keyof MessageRoleMap
  source?: { kind?: string } & Partial<
    Pick<ModelMessageSource, 'provider' | 'model'>
  >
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
export type Block = Pick<TextBlock | ReasoningBlock, 'type' | 'text'>
export type StreamEvent =
  | (Extract<StreamChunk, { type: 'block-start' }> & {
      blockType: Block['type']
    })
  | Extract<StreamChunk, { type: 'text-delta' | 'reasoning-delta' }>
  | (Extract<StreamChunk, { type: 'block-end' }> & { block: Block })
  | (Extract<StreamChunk, { type: 'finish' }> & {
      reason: { kind: 'max-tokens' | 'stop' }
    })
