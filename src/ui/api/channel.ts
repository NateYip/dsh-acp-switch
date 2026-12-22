import {
  QueryClient,
  QueryObserver,
  type QueryObserverResult,
} from '@tanstack/query-core'
import type {
  Channel,
  UiContext,
  State,
  Run,
  Outputs,
  Listener,
} from '../types.js'
import type { Method, Params, Rpc } from '../../shared/contracts.js'
import type { Menu } from '../../shared/events.js'
import { messageOf } from '../../shared/check.js'
import { openFile } from '../adapters/open-file.js'

export function channel(ctx: UiContext, session: string, rpc: Rpc): Channel {
  const listeners = new Set<Listener>(),
    commandListeners = new Set<Listener>()
  let state: State = {
    agents: [],
    chats: [],
    questions: [],
    session,
    params: {},
  }
  const update = (changes: Partial<State>) => {
    const previous = state
    state = { ...state, ...changes }
    listeners.forEach((f) => f())
    if (
      previous.commandRevision !== state.commandRevision ||
      previous.offline !== state.offline
    )
      commandListeners.forEach((f) => f())
  }
  // A channel belongs to one DSH composer. Keep manage-mode responses out of
  // shared query caches, and cancel stale reads when the selection changes.
  const client = new QueryClient()
  const key = ['acp-menu', session]
  const observer = new QueryObserver<Menu>(client, {
    queryKey: key,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    structuralSharing: false,
    refetchInterval: () => (state.pending || state.busy ? 400 : 2500),
    refetchIntervalInBackground: true,
    queryFn: ({ signal }) =>
      rpc(
        'menu',
        {
          session,
          cwd: ctx.sessions.list.getSnapshot().byId[session]?.cwd,
          agent: state.managed,
          manage: state.manage,
          commandRevision: state.commandRevision,
        },
        signal,
      ),
  })
  let unsubscribe: Listener | undefined
  function receive(result: QueryObserverResult<Menu>) {
    if (result.isFetching) return
    if (result.isError)
      update({ offline: true, error: messageOf(result.error) })
    else if (result.isSuccess)
      update({
        info: null,
        auth: null,
        notice: null,
        selected: null,
        chats: [],
        ...result.data,
        offline: false,
      })
  }
  const refresh = async () => {
    await client.cancelQueries({ queryKey: key }, { silent: true })
    const result = await observer.refetch()
    if (!unsubscribe) receive(result)
  }
  const show: Channel['show'] = (page, managed = null, params = {}) => {
    update({
      page,
      manage: !!page,
      managed,
      info: null,
      chats: [],
      error: null,
      message: null,
      params,
    })
    void refresh()
  }
  const close = () => show(null)
  const run: Run = async (method, args, then, quiet = false) => {
    if (state.pending && method !== 'answer')
      return {
        ok: false,
        error: { code: 'acp/busy', message: '请等待当前操作完成' },
      }
    const changing = [
      'bind',
      'adopt',
      'forget',
      'close',
      'delete',
      'config',
    ].includes(method)
    const registry = ctx.conversation.blocks
    const block = {
      reason:
        method === 'config' ? '正在更新 ACP 会话配置…' : '正在切换 ACP Agent…',
    }
    const lock = changing && !registry.storeFor(session).getSnapshot()
    if (lock) registry.set(session, block)
    if (method !== 'answer')
      update({ pending: true, operation: method, error: null, message: null })
    else update({ error: null })
    try {
      const data = typeof args === 'function' ? args() : args
      let value: Outputs[typeof method]
      if (method === 'adopt') {
        const saved =
          'registryId' in data && data.registryId
            ? await rpc('addPreset', {
                ...data,
                session,
              } as Params<'addPreset'>)
            : await rpc('add', { ...data, session } as Params<'add'>)
        show('manage', saved.id)
        value = (await rpc('bind', {
          session,
          agent: saved.id,
        })) as Outputs[typeof method]
      } else
        value = (await rpc(
          method as Method,
          {
            session,
            cwd: state.cwd,
            agent: state.managed || state.selected?.agent,
            ...data,
          } as Params<Method>,
        )) as Outputs[typeof method]
      await then?.(value)
      return { ok: true, value }
    } catch (e) {
      if (
        method === 'bind' &&
        typeof args !== 'function' &&
        'agent' in args &&
        args.agent &&
        !state.manage
      )
        show('manage', args.agent)
      if (!quiet) update({ error: messageOf(e) })
      return {
        ok: false,
        error: { code: 'acp/config', message: messageOf(e), details: {} },
      }
    } finally {
      // Keep the composer and selection locked until they agree on the
      // new binding and the model options returned by the agent.
      try {
        await refresh()
      } finally {
        if (lock && registry.storeFor(session).getSnapshot() === block)
          registry.set(session, undefined)
        if (method !== 'answer') update({ pending: false, operation: null })
      }
    }
  }
  return {
    get: () => state,
    show,
    close,
    directory: () => ctx.modelDirectories.directoryFor(session),
    watchCommands(listener) {
      commandListeners.add(listener)
      return () => commandListeners.delete(listener)
    },
    serializeReference: (actx, ref, signal) =>
      ctx.inputTriggers
        .sessionOf(actx)
        .serializeReference(ref.source, ref.ref, signal),
    request: (method, ...args) =>
      rpc(method, { ...args[0], session } as Params<typeof method>),
    input: () => ctx.conversation.input.for(ctx.sessions.binding(session).ctx),
    openFile: (path, line) => openFile(ctx, session, path, line),
    subscribe: (f) => {
      listeners.add(f)
      if (listeners.size === 1) unsubscribe = observer.subscribe(receive)
      return () => {
        listeners.delete(f)
        if (!listeners.size) {
          unsubscribe?.()
          unsubscribe = undefined
        }
      }
    },
    update,
    refresh,
    run,
  }
}
