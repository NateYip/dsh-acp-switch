import type { Event } from '../../shared/events.js'

// One deadline per connection. Busy connections own no timer: the last
// operation to finish (or a change in live state) starts a fresh idle window.
export class IdleRelease {
  private timer?: NodeJS.Timeout
  private delay = 0
  private pending = 0
  private tasks = new Map<string, Set<string>>()

  constructor(
    private canRelease: () => boolean,
    private release: () => void,
  ) {}

  setMinutes(minutes: number) {
    const delay = minutes * 60_000
    // Node otherwise treats an overflowing delay as a 1 ms timeout.
    this.delay = delay > 0 && delay <= 0x7fffffff ? delay : 0
    this.touch()
  }

  private eligible() {
    return (
      this.delay > 0 && !this.pending && !this.tasks.size && this.canRelease()
    )
  }

  touch() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (!this.eligible()) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.eligible()) this.release()
    }, this.delay)
    this.timer.unref()
  }

  hold() {
    if (++this.pending === 1) this.touch()
    return () => {
      if (--this.pending === 0) this.touch()
    }
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    const done = this.hold()
    try {
      return await work()
    } finally {
      done()
    }
  }

  // A tool or compaction can outlive its initiating RPC. IDs are local to
  // the reporting session; partial updates without a status retain it.
  observe(sid: string, event: Event) {
    let key: string, running: boolean
    if (event.sessionUpdate === 'compaction_update') {
      key = 'compact:' + event.compactionId
      running = event.status === 'in_progress'
    } else if (
      event.sessionUpdate === 'tool_call' ||
      event.sessionUpdate === 'tool_call_update'
    ) {
      if (event.status == null) return
      key = 'tool:' + event.toolCallId
      running = event.status === 'pending' || event.status === 'in_progress'
    } else return
    const tasks = this.tasks.get(sid) ?? new Set<string>()
    if (running) tasks.add(key)
    else tasks.delete(key)
    if (tasks.size) this.tasks.set(sid, tasks)
    else this.tasks.delete(sid)
  }

  clear(sid: string) {
    this.tasks.delete(sid)
  }
}
