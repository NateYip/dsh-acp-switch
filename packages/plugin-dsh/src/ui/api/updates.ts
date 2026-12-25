import { newer } from '../../shared/updates.js'
import type { Params, Results, Rpc } from '../../shared/contracts.js'

type Request = Params<'updates'>
type Snapshot = {
  info?: Results['updates']
  pending?: Request['action']
  failed?: boolean
  available?: boolean
}

const reconnectInterval = 1500
const reconnectTimeout = 90000

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function isAvailable(info: Results['updates']) {
  return (
    info.outcome !== 'restart' &&
    (info.outcome !== 'pending' || !!info.pendingBuilds?.length) &&
    !!info.latest &&
    newer(info.latest, info.current)
  )
}

// One update check per client, shared by every composer and the settings page.
export function createUpdates(rpc: Rpc) {
  const listeners = new Set<() => void>()
  let state: Snapshot = {}
  let active: AbortController | undefined
  function publish(next: Snapshot) {
    state = next
    listeners.forEach((listener) => listener())
  }
  async function recover(signal: AbortSignal) {
    const deadline = Date.now() + reconnectTimeout
    while (!signal.aborted && Date.now() < deadline) {
      await sleep(reconnectInterval, signal)
      try {
        return await rpc('updates', { action: 'status' }, signal)
      } catch {
        /* Host plugin is still unloading or reinstalling. */
      }
    }
    throw Error('update reconnect timed out')
  }
  async function run(request: Request, options?: { quiet?: boolean }) {
    if (active) return
    const controller = new AbortController()
    active = controller
    if (!options?.quiet)
      publish({ ...state, pending: request.action, failed: false })
    try {
      let info: Results['updates']
      try {
        info = await rpc('updates', request, controller.signal)
      } catch (e) {
        if (controller.signal.aborted || request.action !== 'install') throw e
        // Under HMR, DSH unloads this plugin while replacing it; wait for the
        // reloaded instance to report the persisted install outcome.
        info = await recover(controller.signal)
      }
      if (controller.signal.aborted) return
      publish({ info, available: isAvailable(info) })
    } catch {
      if (!controller.signal.aborted)
        publish({
          ...state,
          pending: undefined,
          failed: options?.quiet ? state.failed : true,
        })
    } finally {
      if (active === controller) active = undefined
    }
  }
  return {
    run,
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start() {
      const refresh = () => void run({ action: 'status' })
      refresh()
      const timer = setInterval(refresh, 3600000)
      return () => {
        clearInterval(timer)
        active?.abort()
        active = undefined
      }
    },
  }
}

export type Updates = ReturnType<typeof createUpdates>
