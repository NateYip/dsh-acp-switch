import type { ComponentType } from 'react'
import type { AgentInput } from '../shared/schemas.js'
import type { Method, Params, Results, RpcResult } from '../shared/contracts.js'
import type { Menu, Chat, FileItem } from '../shared/events.js'
import type { Catalog, Selection } from '../shared/model-options.js'

export type View = 'browse' | 'manage' | 'manual' | 'edit' | 'files'
export type FormDefaults = Partial<AgentInput> & { query?: string }
export type State = Partial<Menu> &
  Pick<Menu, 'agents' | 'questions'> & {
    session: string
    page?: View | null
    manage?: boolean
    managed?: string | null
    error?: string | null
    message?: string | null
    offline?: boolean
    pending?: boolean
    operation?: Action | null
    params: FormDefaults
    follow?: boolean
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
  get(): State
  update(changes: Partial<State>): void
  show(page: View | null, managed?: string | null, params?: FormDefaults): void
  close(): void
  refresh(): Promise<void>
  subscribe(listener: Listener): Listener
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
export type TailProps = {
  bus: Channel
  turn: { turn: number; end?: unknown }
  session: string
  openFile?: OpenFile
}
export type FileReference = FileItem & { session: string }
export interface UiContext {
  modelDirectories: { directoryFor(session: string): Directory }
  sessions: {
    list: { getSnapshot(): { byId: Record<string, { cwd?: string }> } }
    binding(session: string): { ctx: unknown }
  }
  conversation: {
    input: { for(ctx: unknown): Editor }
    blocks: {
      storeFor(id: string): { getSnapshot(): Block | undefined }
      set(id: string, v?: Block): void
    }
  }
  sidebarRight: {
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
    register(
      options: {
        name: string
        id: string
        order: number
        inject(session: string): { bus: Channel; session?: string }
      },
      component: ComponentType<TailProps>,
    ): Listener
  }
}
