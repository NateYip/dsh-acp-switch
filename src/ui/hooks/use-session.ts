import { useEffect, useState, useSyncExternalStore } from 'react'
import { followActivity } from '../api/activity.js'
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

export function useTurnEvents(bus: Channel, number: number) {
  const [events, setEvents] = useState<StoredEvent[]>([])
  const present = useSyncExternalStore(bus.subscribe, () =>
    Boolean(bus.get().turnVersions?.[number]),
  )
  useEffect(() => {
    setEvents([])
    if (!present) return
    return followActivity(
      bus,
      { turn: number },
      (page) => setEvents((items) => [...items, ...page]),
      () => {},
      {
        trim: (seqs) => {
          const removed = new Set(seqs)
          setEvents((items) => items.filter((item) => !removed.has(item.seq)))
        },
        replace: (page) => setEvents(page),
      },
    )
  }, [bus, number, present])
  return present ? events : []
}
