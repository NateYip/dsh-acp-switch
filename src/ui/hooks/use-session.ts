import { useEffect, useState, useSyncExternalStore, useRef } from 'react'
import type { StoredEvent } from '../../shared/events.js'
import type { Channel, State } from '../types.js'

export function useData(bus: Channel) {
  return useSyncExternalStore(bus.subscribe, bus.get)
}

export function followsFiles(s: State) {
  return s.follow ?? s.preferences?.follow ?? false
}

// Turn tails are mounted independently of the session dock. Subscribe to
// individual flags so unrelated menu refreshes don't rerender the transcript.
export function usePreference(
  bus: Channel,
  key: 'follow' | 'showChildren' | 'showUsage',
) {
  return useSyncExternalStore(bus.subscribe, () => {
    const s = bus.get()
    return key === 'follow' ? followsFiles(s) : s.preferences?.[key] !== false
  })
}

export function useTurnEvents(bus: Channel, number: number, closed: boolean) {
  const [events, setEvents] = useState<StoredEvent[]>([])
  const cursor = useRef(0)
  const version = useSyncExternalStore(bus.subscribe, () =>
    closed
      ? bus.get().turnVersions?.[number]
      : bus.get().turns?.includes(number),
  )
  useEffect(() => {
    cursor.current = 0
    setEvents([])
  }, [bus, number])
  useEffect(() => {
    if (!version) return
    let stale = false,
      timer: ReturnType<typeof setTimeout> | undefined
    async function read() {
      try {
        const page = await bus.request('turn', {
          turn: number,
          after: cursor.current,
        })
        if (stale) return
        if (page.length) {
          cursor.current = page.at(-1)!.seq
          setEvents((items) => [...items, ...page])
        }
        if (!closed || page.length === 100)
          timer = setTimeout(read, page.length === 100 ? 0 : 450)
      } catch {
        if (!stale) timer = setTimeout(read, 1500)
      }
    }
    void read()
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [bus, number, closed, version])
  return events
}
