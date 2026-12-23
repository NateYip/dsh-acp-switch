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
import type { Method, Params, Rpc, Results } from '../../shared/contracts.js'
import type { Menu } from '../../shared/events.js'
import { AcpError, type MessageKey } from '../../shared/check.js'
import { zh } from '../../shared/errors.js'
import { language, t } from '../locales/index.js'
import { openFile } from '../adapters/open-file.js'

export function localizedMessage(e: unknown) {
  if (e instanceof AcpError) return t(e.key, e.params)
  return e instanceof Error ? e.message : t('error.unknown')
}

export function rpcError({
  code,
  message,
  details,
}: {
  code: string
  message: string
  details?: Record<string, unknown>
}) {
  const key = code.replace(/^acp\//, 'error.') as MessageKey
  if (!code.startsWith('acp/') || !Object.hasOwn(zh, key))
    return new Error(message)
  const error = new AcpError(
    key,
    typeof details?.name === 'string' ? { name: details.name } : {},
  )
  error.message = localizedMessage(error)
  return error
}

export function channel(
  ctx: UiContext,
  scope: string | null,
  rpc: Rpc,
): Channel {
  // The plugin page is root-scoped. Never invent a composer or send a session id.
  const global = scope === null
  const session = scope ?? ''
  const allowed = new Set([
    'discover',
    'add',
    'addPreset',
    'editAgent',
    'removeAgent',
    'secret',
    'gateway',
    'savePreferences',
  ])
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
  type Snapshot = Menu | Results['settings']
  const observer = new QueryObserver<Snapshot>(client, {
    queryKey: key,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    structuralSharing: false,
    refetchInterval: global
      ? false
      : () =>
          state.pending ||
          state.busy ||
          state.children?.some(
            (c) => c.state === 'running' || c.state === 'requires_action',
          )
            ? 400
            : 2500,
    refetchIntervalInBackground: true,
    queryFn: ({ signal }) =>
      global
        ? rpc('settings', {}, signal)
        : rpc(
            'menu',
            {
              session,
              locale: language() === 'zh' ? 'zh' : 'en',
              cwd: ctx.sessions.list.getSnapshot().byId[session]?.cwd,
              agent: state.managed,
              manage: state.manage,
              commandRevision: state.commandRevision,
            },
            signal,
          ),
  })
  let unsubscribe: Listener | undefined
  let offlineError: State['error']
  function receive(result: QueryObserverResult<Snapshot>) {
    if (result.isFetching) return
    if (result.isError) {
      const failure = result.error
      offlineError = () => localizedMessage(failure)
      update({
        offline: true,
        children: [],
        notices: [],
        questions: [],
        terminalLoginKey: undefined,
        error: offlineError,
      })
    } else if (result.isSuccess) {
      update({
        ...(offlineError && state.error === offlineError
          ? { error: null }
          : {}),
        info: null,
        auth: null,
        notice: null,
        noticeKey: undefined,
        gatewayKey: undefined,
        gatewayName: undefined,
        terminalLoginKey: undefined,
        selected: null,
        chats: [],
        ...result.data,
        offline: false,
      })
      offlineError = undefined
    }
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
    if (!global) void refresh()
  }
  const close = () => show(null)
  const run: Run = async (method, args, then, quiet = false) => {
    if (state.pending && method !== 'answer')
      return {
        ok: false,
        error: { code: 'acp/busy', message: t('error.pending') },
      }
    const changing = [
      'bind',
      'adopt',
      'forget',
      'close',
      'delete',
      'config',
    ].includes(method)
    const registry = global ? undefined : ctx.conversation.blocks
    const block = {
      reason:
        method === 'config' ? t('error.updating') : t('error.switchAgent'),
    }
    const lock =
      changing && registry && !registry.storeFor(session).getSnapshot()
    if (lock) registry.set(session, block)
    if (method !== 'answer')
      update({ pending: true, operation: method, error: null, message: null })
    else update({ error: null })
    try {
      if (global && !allowed.has(method))
        throw new AcpError('error.unknownOperation')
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
          global
            ? ((method === 'savePreferences'
                ? data
                : { agent: state.managed, ...data }) as Params<Method>)
            : ({
                session,
                cwd: state.cwd,
                agent: state.managed || state.selected?.agent,
                ...data,
              } as Params<Method>),
        )) as Outputs[typeof method]
      await then?.(value)
      return { ok: true, value }
    } catch (e) {
      if (
        !global &&
        method === 'bind' &&
        typeof args !== 'function' &&
        'agent' in args &&
        args.agent &&
        !state.manage
      )
        show('manage', args.agent)
      if (!quiet) update({ error: () => localizedMessage(e) })
      return {
        ok: false,
        error: {
          code: e instanceof AcpError ? e.code : 'acp/config',
          message: localizedMessage(e),
          details: e instanceof AcpError ? e.params : {},
        },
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
    get openSettings() {
      const navigation = ctx.get?.('pluginNavigation')
      return navigation
        ? () => navigation.openBundle('dsh-acp-switch')
        : undefined
    },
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
    request: (method, ...args) => {
      if (global && method !== 'discover')
        return Promise.reject(new AcpError('error.unknownOperation'))
      return rpc(method, { ...args[0], ...(!global && { session }) } as Params<
        typeof method
      >)
    },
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
