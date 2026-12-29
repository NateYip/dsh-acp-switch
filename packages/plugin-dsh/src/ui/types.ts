import type { ComponentType } from 'react'
import type { LocaleService, DisplayText } from './locales/index.js'
import type { AgentInput } from '../shared/schemas.js'
import type { Method, Params, Results, RpcResult } from '../shared/contracts.js'
import type { Menu, Chat, FileItem, LiveFrame } from '../shared/events.js'
import type { Catalog, Selection } from '../shared/model-options.js'

export type View = 'browse' | 'manage' | 'manual' | 'edit'
export type FormDefaults = Partial<AgentInput> & { query?: string }
export type State = Partial<Menu> &
  Pick<Menu, 'agents' | 'questions'> & {
    session: string
    streamId?: string
    streamClosed?: boolean
    page?: View | null
    manage?: boolean
    managed?: string | null
    chatLimit?: number
    error?: DisplayText | null
    message?: DisplayText | null
    offline?: boolean
    pending?: boolean
    operation?: Action | null
    params: FormDefaults
    follow?: boolean
    preferences?: {
      follow?: boolean
      showChildren?: boolean
      showUsage?: boolean
    }
    modelFallback?: boolean
  }
export type Action = Method | 'adopt'
export type Inputs = { [K in Method]: Omit<Params<K>, 'session'> } & {
  adopt: AgentInput | Params<'addPreset'>
}
export type Outputs = Results & { adopt: Chat }
export type Run = <K extends Action>(
  method: K,
  args: Inputs[K] | (() => Inputs[K]),
  then?: (result: Outputs[K]) => unknown,
  quiet?: boolean,
) => Promise<RpcResult<Outputs[K]>>
export type Listener = () => void
export interface Channel {
  readonly openSettings?: () => void
  get(): State
  update(changes: Partial<State>): void
  show(page: View | null, managed?: string | null, params?: FormDefaults): void
  close(): void
  refresh(): Promise<void>
  reconnectStream?(): void
  subscribe(listener: Listener): Listener
  onFrame(listener: (frame: LiveFrame) => void): Listener
  receiveFrame(frame: LiveFrame): void
  watchCommands(listener: Listener): Listener
  directory(): Directory
  run: Run
  request<K extends Method>(
    method: K,
    ...args: {} extends Inputs[K] ? [input?: Inputs[K]] : [input: Inputs[K]]
  ): Promise<Results[K]>
  input(): Editor
  openFile(path: string, line?: number): void
  serializeReference(
    ctx: unknown,
    ref: Occurrence,
    signal: AbortSignal,
  ): Promise<string>
}
export type Props = { s: State; bus: Channel }
export type Occurrence = {
  offset: number
  length: number
  clipboardText: string
  source: string
  ref: string
}
export interface Editor {
  state: { getSnapshot(): { draft: string; occurrences: Occurrence[] } }
  canInsertReferences(): boolean
  addReferences(refs: InlineReference[]): boolean
  focus(): void
}
export type InlineReference = {
  ref: string
  source: string
  appearance: string
  clipboardText: string
  label: string
}
export type Attachment = NonNullable<Params<'command'>['attachments']>[number]
export type Scope = { sessionId: string }
export type Candidate = {
  name: string
  value?: string | null
  description?: string
  section?: string
  icon?: unknown
  hint?: string | null
  drill?: boolean
}
export type Search = { query: string; position: string; signal: AbortSignal }
export type SelectionEvent = { session: Scope; candidate: Candidate }
export type Claim = {
  name: string
  token: string
  hint?: string | null
  attachments: boolean
  submit(
    args: string,
    ctx: unknown,
    attachments: Attachment[],
  ): Promise<{ kind: string }>
}
interface Source {
  name: string
  trigger: string
  showGroupTitle: boolean
  order?: number
  candidates(scope: Scope, req: Search): Promise<Candidate[]>
  onPick(
    event: SelectionEvent,
  ):
    | { claim: Claim }
    | { insert: InlineReference }
    | { text: string; continue: boolean }
    | undefined
  matchSpace?(scope: Scope, token: string): { claim: Claim } | undefined
  matchEnter?(
    scope: Scope,
    line: string,
    signal: AbortSignal,
    envelope: { attachments?: unknown },
  ): Promise<{ claim: Claim } | undefined>
  matchClaim?(
    scope: Scope,
    token: string,
    signal: AbortSignal,
  ): Promise<Claim | undefined>
  openReference?(scope: Scope, ref: { ref: string }): boolean
  codec?: {
    clipboardText(ref: string): string
    serialize(ref: string, signal: AbortSignal): Promise<string>
  }
}
export interface Directory {
  store: {
    getSnapshot(): Catalog
    subscribe(listener: Listener): Listener
    set(data: Catalog): void
  }
  load(): Promise<Catalog>
  select(value: Selection): Promise<RpcResult<void>>
}
export type Block = { reason: string }
export type OpenFile = (path: string, options?: { line: number }) => void
export type ActivityNodeData = {
  readonly turn: number
  readonly closed: boolean
}
export type ConversationLocation =
  | {
      readonly kind: 'turn' | 'step'
      readonly turn: {
        readonly turn: number
        readonly status: 'open' | 'closed' | 'unknown'
        readonly end?: { readonly seq: number }
      }
    }
  | { readonly kind: 'session' | 'unresolved' }
export type SessionEventLike = {
  readonly type: string
  readonly seq: number
  readonly data?: Record<string, unknown>
}
export type ConversationMatch = {
  readonly event: SessionEventLike
  readonly location: ConversationLocation
}
export type ConversationNodeContext<State = unknown> = {
  readonly key: string
  readonly id: string
  readonly state?: State
  readonly start?: ConversationMatch
  readonly matches: readonly ConversationMatch[]
}
export type ConversationNodeDefinition<State = unknown> = {
  readonly kind: string
  readonly target: 'chat'
  match(event: SessionEventLike): { readonly id: string; readonly role: 'start' | 'update' } | null
  start(context: ConversationNodeContext<State>, match: ConversationMatch): State
  update(
    context: ConversationNodeContext<State> & { readonly state: State },
    match: ConversationMatch,
  ): State
  buildViewNode(context: ConversationNodeContext<State>): {
    readonly key: string
    readonly kind: string
    readonly id: string
    readonly target: 'chat'
    readonly anchorSeq: number
    readonly location: ConversationLocation
    readonly visibility: 'visible' | 'hidden'
    readonly groupTree?: 'exchange' | 'input' | 'turn' | 'process'
    readonly data: unknown
  } | null
}
export type ChatNodeProps = {
  bus: Channel
  session: string
  node: { readonly data: ActivityNodeData }
  openFile?: OpenFile
}
export type TurnTailProps = {
  bus: Channel
  turn: { readonly turn: number }
  seq: number
  openFile?: (path: string) => void
}
export type PendingInteraction = {
  readonly key: string
  readonly kind: string
  readonly sessionId: string
}
export type AcpPendingInteraction = PendingInteraction & {
  readonly kind: 'acp-question'
  readonly bus: Channel
}
export type ComposerProps = {
  matched: AcpPendingInteraction
  renderFactorySlot?: import('./adapters/approval.js').RenderApproval
}
export type FileReference = FileItem & { session: string }
type DirectoryProjection = { workingDirectory?: unknown }
export type UiService =
  | 'uiConversation'
  | 'uiSession'
  | 'modelDirectories'
  | 'sidebarRight'
  | 'inputTriggers'
export interface UiContext {
  get?(name: 'pluginNavigation'): { openBundle(name: string): void } | undefined
  get?<K extends UiService>(name: K): UiContext[K] | undefined
  inject(names: string[], apply: (scope: UiContext) => void): void
  locale: LocaleService
  modelDirectories?: { directoryFor(session: string): Directory }
  sessions: {
    list: {
      getSnapshot(): {
        byId: Record<string, { cwd?: string; projectionValues?: DirectoryProjection }>
        projectionsBySession?: Record<string, { values?: DirectoryProjection }>
      }
    }
    binding(session: string): {
      ctx: unknown
      session: {
        workingDirectory?(): string | undefined
        projections: { faceOf(key: string): { getSnapshot(): unknown } }
      }
    } | undefined
  }
  uiConversation?: {
    events: {
      register<State>(definition: ConversationNodeDefinition<State>): Listener
    }
  }
  uiSession?: {
    registerPendingInteraction<T extends PendingInteraction>(
      precedence: (interaction: T) => number,
    ): (interaction: T, delegate?: () => unknown) => Listener
  }
  conversation: {
    input: { for(ctx: unknown): Editor }
    blocks: {
      storeFor(id: string): { getSnapshot(): Block | undefined }
      set(id: string, v?: Block): void
    }
  }
  sidebarRight?: {
    openResource(address: string, options?: { params: { line: number } }): void
  }
  inputTriggers: {
    registerSource(source: Source): Listener
    sessionOf(ctx: unknown): {
      serializeReference(
        source: string,
        ref: string,
        signal: AbortSignal,
      ): Promise<string>
    }
  }
  effect(fn: () => Listener, label: string): void
  connection: {
    generation?: {
      getSnapshot(): number | undefined
      subscribe(listener: Listener): Listener
    }
    rpc: {
      call<K extends Method>(
        path: string,
        method: K,
        payload: Params<K>,
        signal: AbortSignal,
      ): Promise<RpcResult<Results[K]>>
    }
  }
  slots: {
    inject(name: string, fn: () => Listener): void
    register<P = Record<string, unknown>>(
      options: {
        name: string
        id?: string
        key?: string
        locale: string
        order?: number
        priority?: number
        select?: (props: { pendingInteraction?: PendingInteraction | null }) => unknown
        inject?: (session: string) => Record<string, unknown>
      },
      component: ComponentType<P>,
    ): Listener
  }
}
