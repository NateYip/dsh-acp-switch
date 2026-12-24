import { newer } from '../../shared/updates.js'
import type { Params, Results, Rpc } from '../../shared/contracts.js'

type Request = Params<'updates'>
type Snapshot = {
  info?: Results['updates']
  pending?: Request['action']
  failed?: boolean
  available?: boolean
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
  async function run(request: Request) {
    if (active) return
    const controller = new AbortController()
    active = controller
    publish({ ...state, pending: request.action, failed: false })
    try {
      const info = await rpc('updates', request, controller.signal)
      if (controller.signal.aborted) return
      const available =
        info.outcome !== 'restart' &&
        info.outcome !== 'pending' &&
        !!info.latest &&
        newer(info.latest, info.current)
      publish({ info, available })
    } catch {
      if (!controller.signal.aborted)
        publish({ ...state, pending: undefined, failed: true })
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
