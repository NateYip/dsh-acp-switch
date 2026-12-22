import { modelCatalog, selectionChange } from '../../shared/model-options.js'

import type { Selection } from '../../shared/model-options.js'
import type { Channel, Directory } from '../types.js'
import type { RpcResult } from '../../shared/contracts.js'
import type { Inputs, State } from '../types.js'
export type ModelState = Pick<
  State,
  'config' | 'agents' | 'pending' | 'busy' | 'offline'
> & { selected?: { agent: string; id: string } | null }
export type ModelBus = Pick<Channel, 'subscribe' | 'refresh'> & {
  get(): ModelState
  run(
    method: 'config',
    args: Inputs['config'],
    then: undefined,
    quiet: boolean,
  ): Promise<RpcResult<void>>
}
const failure = (message: string): RpcResult<void> => ({
  ok: false,
  error: { code: 'acp/config', message, details: {} },
})
const attached = new WeakMap<
  Directory,
  { count: number; restore: () => void }
>()

// DSH 0.3 uses the same instance for the composer and /model. Its label
// and pane slots cannot replace the built-in model rows. Adapt just that
// session's public directory while bound; never patch a prototype, the
// resolver, the shared provider catalog, or DSH's persistence RPC.
export function attachModels(directory: Directory, bus: ModelBus) {
  // The same session can be visible in more than one mounted composer.
  let binding = attached.get(directory)
  if (!binding) {
    binding = { count: 0, restore: bindDirectory(directory, bus) }
    attached.set(directory, binding)
  }
  binding.count++
  return () => {
    if (--binding.count === 0) {
      attached.delete(directory)
      binding.restore()
    }
  }
}

function bindDirectory(directory: Directory, bus: ModelBus) {
  const { store } = directory
  if (!store?.set || !store.subscribe || !directory.load || !directory.select)
    throw Error('无法接入 DSH 模型菜单')
  const originalLoad = directory.load
  const originalSelect = directory.select
  const ownLoad = Object.hasOwn(directory, 'load')
  const ownSelect = Object.hasOwn(directory, 'select')
  let native = store.getSnapshot(),
    active = true,
    catalog: ReturnType<typeof modelCatalog> | undefined,
    revision: string | undefined,
    chat: string | undefined,
    pending: Selection | null = null
  let writing = false
  function publish() {
    if (!active || !catalog) return
    writing = true
    try {
      store.set(
        pending ? { ...catalog, status: 'selecting', pending } : catalog,
      )
    } finally {
      writing = false
    }
  }
  const sync = () => {
    const s = bus.get()
    if (!s.selected || !active) return
    if (chat === s.selected.id && revision === s.config?.revision) return
    chat = s.selected.id
    revision = s.config?.revision
    const agent = s.agents.find((a) => a.id === s.selected!.agent)
    catalog = modelCatalog(chat, agent?.name || 'ACP', s.config)
    publish()
  }

  async function load() {
    if (active) await bus.refresh()
    return store.getSnapshot()
  }
  async function select(selection: Selection): Promise<RpcResult<void>> {
    const s = bus.get()
    if (s.pending || s.busy || pending) return failure('请在当前任务结束后切换')
    if (!active || !s.selected || chat !== s.selected.id || s.offline)
      return failure('会话已改变，请重新打开模型菜单')
    if (!s.config || !catalog || !revision)
      return failure('请从 Agent 菜单重新连接')
    try {
      const change = selectionChange(catalog, s.config, selection)
      if (!change) return { ok: true, value: undefined }
      pending = selection
      publish()
      return await bus.run(
        'config',
        { id: chat, revision, ...change },
        undefined,
        true,
      )
    } catch (e) {
      return failure(e instanceof Error ? e.message : '无法选择模型')
    } finally {
      pending = null
      publish()
    }
  }
  function restore() {
    if (!active) return
    active = false
    offDirectory()
    offBus()
    if (directory.load === load) {
      if (ownLoad) directory.load = originalLoad
      else Reflect.deleteProperty(directory, 'load')
    }
    if (directory.select === select) {
      if (ownSelect) directory.select = originalSelect
      else Reflect.deleteProperty(directory, 'select')
    }
    // The host projection may still be catching up to the unbind RPC.
    // A real native refresh reconciles the catalog, selection and effort.
    store.set(native)
    void directory.load().catch(() => {})
  }
  // The host also publishes on reconnect and when provider credentials
  // change. Keep its latest native snapshot for teardown, then reapply ACP.
  const offDirectory = store.subscribe(() => {
    if (writing || !active) return
    const next = store.getSnapshot()
    if (next.groups[0]?.id?.startsWith('acp-switch:')) return
    if (
      next.current?.provider !== 'acp-switch' &&
      !next.current?.provider?.startsWith('acp-switch:') &&
      !next.pending?.provider?.startsWith('acp-switch:')
    )
      native = next
    publish()
  })
  const offBus = bus.subscribe(sync)
  try {
    directory.load = load
    directory.select = select
    sync()
  } catch (e) {
    restore()
    throw e
  }
  return restore
}
