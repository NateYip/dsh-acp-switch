import { useEffect, useState, useSyncExternalStore } from 'react'
import { followActivity } from '../api/activity.js'
import { t } from '../locales/index.js'
import type { StoredEvent } from '../../shared/events.js'
import type { Channel, State } from '../types.js'

export function busyLabel(s: Pick<State, 'busyReason' | 'queuedCount'>) {
  switch (s.busyReason) {
    case 'switching':
      return t('menu.busySwitching')
    case 'cancelling':
      return t('menu.busyCancelling')
    case 'configuring':
      return t('menu.busyConfiguring')
    case 'turn':
      return t('menu.busyTurn')
    case 'dshRunning':
      return t('menu.busyDsh')
    case 'queued':
      return t('menu.busyQueued', { count: Math.max(1, s.queuedCount ?? 1) })
    case 'external':
      return t('menu.busyExternal')
    default:
      return null
  }
}

export function connectionLabel(s: Pick<State, 'connectionState'>) {
  switch (s.connectionState) {
    case 'connected':
      return t('menu.statusConnected')
    case 'standby':
      return t('menu.statusStandby')
    case 'connecting':
      return t('menu.statusConnecting')
    default:
      return t('menu.statusDisconnected')
  }
}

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
