import type { StoredEvent } from '../../shared/events.js'
import type { Channel } from '../types.js'

type View = { turn: number } | { id: string; childId: string }

// Subscribe before reading the baseline. While a page is in flight, keep
// only a high-water mark, not a second unbounded copy of the event stream.
// SQLite IDs are global: non-consecutive IDs are normal within a view.
export function followActivity(
  bus: Channel,
  view: View,
  append: (events: StoredEvent[]) => void,
  failed: (error: boolean) => void,
  options?: {
    trim?: (seqs: readonly number[]) => void
    replace?: (events: StoredEvent[]) => void
  },
) {
  let after = 0
  let through = 0
  let disposed = false
  let reading = false
  let repair = false
  let reset = false
  let reconnecting: string | undefined
  const trimmed = new Set<number>()

  async function sync() {
    if (reading || disposed) return
    reading = true
    try {
      do {
        const full = reset
        if (full) {
          reset = false
          after = 0
          trimmed.clear()
        }
        repair = false
        const requested = through
        if ('turn' in view) {
          const events = await bus.request('turn', { ...view, after })
          if (disposed) return
          if (reset) continue
          if (events.length) after = events.at(-1)!.seq
          const fresh = trimmed.size
            ? events.filter((item) => !trimmed.has(item.seq))
            : events
          if (full) options?.replace?.(fresh)
          else if (fresh.length) append(fresh)
          if (events.length === 100) repair = true
          else if (requested === through) through = after
        } else {
          const page = await bus.request('childEvents', { ...view, after })
          if (disposed) return
          after = page.after
          if (page.events.length) append(page.events)
          if (page.more) repair = true
          else if (requested === through) through = after
        }
        failed(false)
      } while (reset || repair || after < through)
    } catch {
      if (!disposed) {
        // The query client already retried. Wait for a live signal or a
        // fresh baseline instead of repeatedly requesting broken history.
        repair = true
        failed(true)
      }
    } finally {
      reading = false
    }
  }
  const off = bus.onFrame((frame) => {
    if (frame.type === 'ready') {
      reconnecting = frame.streamId
    }
    if (frame.type === 'trim') {
      if ('turn' in view && frame.turn === view.turn) {
        for (const seq of frame.seqs) trimmed.add(seq)
        options?.trim?.(frame.seqs)
      }
      return
    }
    if (frame.type !== 'activity') return
    const event = frame.event
    let seq = event.seq
    if ('turn' in view) {
      if (frame.turn !== view.turn || trimmed.has(seq)) return
    } else {
      if (
        frame.chat !== view.id ||
        frame.childSeq === undefined ||
        (event.childId !== view.childId &&
          !(
            event.sessionUpdate === 'subagent_update' &&
            event.sessionId === view.childId
          ))
      )
        return
      seq = frame.childSeq
    }
    if (seq <= after) return
    through = Math.max(through, seq)
    if (reading || reconnecting || !bus.get().turnVersions) return
    if (repair || reset) {
      void sync()
      return
    }
    after = seq
    append([{ ...event, seq }])
  })
  // A reconnect refreshes the menu. Only repair mounted turns that
  // actually changed during the disconnection.
  const check = () => {
    const state = bus.get()
    let reconnected = false
    if (reconnecting) {
      if (state.streamId !== reconnecting) return
      reconnecting = undefined
      reconnected = true
      if ('childId' in view) {
        repair = true
        void sync()
      }
    }
    if (!('turn' in view)) return
    const latest = state.turnVersions?.[view.turn] ?? 0
    if (reconnected && options?.replace && latest < after) {
      reset = true
      through = latest
      void sync()
      return
    }
    through = Math.max(through, latest)
    if (through > after) void sync()
  }
  const stop = bus.subscribe(check)
  if ('turn' in view) check()
  else void sync()
  return () => {
    disposed = true
    stop()
    off()
  }
}
