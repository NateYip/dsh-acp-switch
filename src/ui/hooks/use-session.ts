import { useEffect, useState, useSyncExternalStore } from 'react'
import type { StoredEvent } from '../../shared/events.js'
import type { Channel } from '../types.js'

export function useData(bus: Channel) {
  return useSyncExternalStore(bus.subscribe, bus.get)
}
export function useTurnEvents(bus: Channel, number: number, closed: boolean) {
  const [events, setEvents] = useState<StoredEvent[]>([])
  const hasDetails = useSyncExternalStore(
    bus.subscribe,
    () => bus.get().turns?.includes(number) ?? false,
  )
  useEffect(() => {
    setEvents([])
    if (!hasDetails) return
    let stale = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      after = 0
    async function read() {
      try {
        const page = await bus.request('turn', { turn: number, after })
        if (stale) return
        if (page.length) {
          after = page.at(-1)!.seq
          setEvents((items) => [...items, ...page])
        }
        if (!closed || page.length === 100)
          timer = setTimeout(read, page.length === 100 ? 0 : 450)
      } catch {
        if (!stale && !closed) timer = setTimeout(read, 1500)
      }
    }
    void read()
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [bus, number, closed, hasDetails])
  return events
}
