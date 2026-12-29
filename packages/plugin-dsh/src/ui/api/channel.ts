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
import type { LiveFrame, Menu } from '../../shared/events.js'
import { AcpError, type MessageKey } from '../../shared/check.js'
import { zh } from '../../shared/errors.js'
import { language, t } from '../locales/index.js'
import { openFile } from '../adapters/open-file.js'
import { sessionCwd, uiService } from '../adapters/services.js'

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
  streamId?: string,
  reconnectStream?: () => void,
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
  const frameListeners = new Set<(frame: LiveFrame) => void>()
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
  // Keep activity/trim changes that arrive after the host took a menu snapshot
  // but before that snapshot reached this page.
  const newTurns = new Map<number, number>()
  const trimmedTurns = new Map<number, number | undefined>()
  type Snapshot = (Menu & { streamId?: string }) | Results['settings']
  const observer = new QueryObserver<Snapshot>(client, {
    queryKey: key,
    networkMode: 'always',
    retry: global ? false : 2,
    gcTime: 0,
    structuralSharing: false,
    queryFn: async ({ signal }) => {
      if (global) return rpc('settings', {}, signal)
      const id = streamId
      newTurns.clear()
      trimmedTurns.clear()
      const menu = await rpc(
        'menu',
        {
          session,
          streamId: id,
          locale: language() === 'zh' ? 'zh' : 'en',
          cwd: sessionCwd(ctx.sessions, session),
          agent: state.managed,
          manage: state.manage,
          chatLimit: state.chatLimit,
          commandRevision: state.commandRevision,
        },
        signal,
      )
      for (const [turn, seq] of newTurns) {
        if (menu.turnVersions[turn]) continue
        menu.turnVersions[turn] = seq
        menu.turns.push(turn)
      }
      for (const [turn, latest] of trimmedTurns) {
        if (latest === undefined) {
          delete menu.turnVersions[turn]
          menu.turns = menu.turns.filter((item) => item !== turn)
        } else {
          menu.turnVersions[turn] = latest
          if (!menu.turns.includes(turn)) menu.turns.push(turn)
        }
      }
      return { ...menu, streamId: id }
    },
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
        cwd: undefined,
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
  // Coalesce bursts without repeatedly cancelling a slow snapshot. An
  // invalidation arriving during a fetch needs one more read after it.
  let dirty = false
  let refreshing = false
  async function invalidate() {
    dirty = true
    if (refreshing) return
    refreshing = true
    try {
      do {
        await Promise.resolve()
        dirty = false
        if (!unsubscribe) return
        if (observer.getCurrentResult().isFetching)
          await observer.refetch({ cancelRefetch: false })
        if (listeners.size) await observer.refetch({ cancelRefetch: false })
      } while (dirty)
    } finally {
      refreshing = false
    }
  }
  const show: Channel['show'] = (page, managed = null, params = {}) => {
    update({
      page,
      manage: !!page,
      managed,
      info: null,
      chats: [],
      chatLimit: undefined,
      hasMoreChats: false,
      error: null,
      message: null,
      params,
    })
    if (!global) void refresh()
  }
  const close = () => show(null)
  let activeAbort: AbortController | null = null
  let activeBlock: { reason: string } | undefined
  const run: Run = async (method, args, then, quiet = false) => {
    const isReset = method === 'reset'
    if (state.pending && method !== 'answer' && !isReset)
      return {
        ok: false,
        error: { code: 'acp/busy', message: t('error.pending') },
      }
    const registry = global ? undefined : ctx.conversation.blocks
    if (isReset) {
      activeAbort?.abort()
      if (activeBlock && registry?.storeFor(session).getSnapshot() === activeBlock)
        registry.set(session, undefined)
      activeBlock = undefined
      if (state.streamClosed) reconnectStream?.()
    } else if (method === 'reconnect' && state.streamClosed) {
      reconnectStream?.()
    }
    const changing = [
      'bind',
      'adopt',
      'reconnect',
      'forget',
      'close',
      'delete',
      'config',
    ].includes(method)
    const block = {
      reason:
        method === 'config'
          ? t('error.updating')
          : method === 'reconnect'
            ? t('error.reconnecting')
            : t('error.switchAgent'),
    }
    const lock =
      changing && registry && !registry.storeFor(session).getSnapshot()
    if (lock) {
      activeBlock = block
      registry.set(session, block)
    }
    const controller = new AbortController()
    if (method !== 'answer') {
      activeAbort = controller
      update({ pending: true, operation: method, error: null, message: null })
    } else update({ error: null })
    try {
      if (global && !allowed.has(method))
        throw new AcpError('error.unknownOperation')
      const data = typeof args === 'function' ? args() : args
      let value: Outputs[typeof method]
      if (method === 'adopt') {
        const saved =
          'registryId' in data && data.registryId
            ? await rpc(
                'addPreset',
                {
                  ...data,
                  session,
                } as Params<'addPreset'>,
                controller.signal,
              )
            : await rpc(
                'add',
                { ...data, session } as Params<'add'>,
                controller.signal,
              )
        show('manage', saved.id)
        value = (await rpc(
          'bind',
          {
            session,
            agent: saved.id,
          },
          controller.signal,
        )) as Outputs[typeof method]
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
          controller.signal,
        )) as Outputs[typeof method]
      await then?.(value)
      return { ok: true, value }
    } catch (e) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          error: {
            code: 'acp/cancelled',
            message: t('error.cancelled'),
            details: {},
          },
        }
      }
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
      const current = method === 'answer' || activeAbort === controller
      try {
        if (current) await refresh()
      } finally {
        if (lock && registry.storeFor(session).getSnapshot() === block)
          registry.set(session, undefined)
        if (activeBlock === block) activeBlock = undefined
        if (method !== 'answer' && activeAbort === controller) {
          activeAbort = null
          update({ pending: false, operation: null })
        }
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
    onFrame(listener) {
      frameListeners.add(listener)
      return () => frameListeners.delete(listener)
    },
    receiveFrame(frame) {
      if (
        global ||
        ('session' in frame && frame.session && frame.session !== session)
      )
        return
      if (frame.type === 'ready') {
        streamId = frame.streamId
        if (state.streamClosed) update({ streamClosed: false })
        if (listeners.size) void refresh()
      } else if (frame.type === 'menu') void invalidate()
      for (const listener of frameListeners) listener(frame)
      // Only announce a new card once. Mounted cards consume deltas directly;
      // later mounts read all pages, and reconnect gets fresh versions.
      if (
        frame.type === 'activity' &&
        frame.turn !== undefined &&
        !state.turnVersions?.[frame.turn]
      ) {
        if (observer.getCurrentResult().isFetching) {
          trimmedTurns.delete(frame.turn)
          newTurns.set(frame.turn, frame.event.seq)
        }
        update({
          turns: [...(state.turns ?? []), frame.turn],
          turnVersions: {
            ...state.turnVersions,
            [frame.turn]: frame.event.seq,
          },
        })
      } else if (frame.type === 'trim') {
        if (observer.getCurrentResult().isFetching) {
          if (frame.latest === undefined) newTurns.delete(frame.turn)
          else newTurns.set(frame.turn, frame.latest)
          trimmedTurns.set(frame.turn, frame.latest)
        }
        const versions = { ...state.turnVersions }
        if (frame.latest === undefined) {
          if (versions[frame.turn] !== undefined) {
            delete versions[frame.turn]
            update({
              turns: (state.turns ?? []).filter((item) => item !== frame.turn),
              turnVersions: versions,
            })
          }
        } else if (versions[frame.turn] !== frame.latest) {
          versions[frame.turn] = frame.latest
          const turns = state.turns ?? []
          update({
            turns: turns.includes(frame.turn) ? turns : [...turns, frame.turn],
            turnVersions: versions,
          })
        }
      }
    },
    show,
    close,
    directory: () => {
      const directory = uiService(ctx, 'modelDirectories')?.directoryFor?.(
        session,
      )
      if (!directory) throw Error(t('session.menuUnavailable'))
      return directory
    },
    watchCommands(listener) {
      commandListeners.add(listener)
      return () => commandListeners.delete(listener)
    },
    serializeReference: async (actx, ref, signal) => {
      const input = uiService(ctx, 'inputTriggers')?.sessionOf?.(actx)
      if (!input?.serializeReference) throw Error(t('session.staleAttachment'))
      return input.serializeReference(ref.source, ref.ref, signal)
    },
    request: (method, ...args) => {
      if (global && method !== 'discover')
        return Promise.reject(new AcpError('error.unknownOperation'))
      const params = { ...args[0], ...(!global && { session }) } as Params<
        typeof method
      >
      // The activity card and file summary can mount together. Share their
      // in-flight history read and bound retries on an unavailable host.
      if (method === 'turn' || method === 'childEvents')
        return client.fetchQuery({
          queryKey: [method, params],
          queryFn: ({ signal }) => rpc(method, params, signal),
          retry: 2,
          gcTime: 0,
          networkMode: 'always',
        })
      return rpc(method, params)
    },
    input: () => {
      const binding = ctx.sessions.binding(session)
      if (!binding) throw Error(t('session.staleCommand'))
      return ctx.conversation.input.for(binding.ctx)
    },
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
    reconnectStream,
    run,
  }
}
