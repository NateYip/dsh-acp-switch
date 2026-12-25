import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'
import type { Host } from '../src/host/dsh.js'
import { registerLive } from '../src/host/live.js'
import type { LiveFrame, StoredEvent } from '../src/shared/events.js'
import type { Rpc } from '../src/shared/contracts.js'
import { followActivity } from '../src/ui/api/activity.js'
import { channel } from '../src/ui/api/channel.js'
import type { UiContext } from '../src/ui/types.js'
import { fakeHost, fixture } from './fixture.js'

const activity = (seq: number): StoredEvent => ({
  seq,
  sessionUpdate: 'cancelling',
})

test(
  'owner SSE attaches only requested sessions and releases subscribers on disconnect',
  { timeout: 10000 },
  async (t) => {
    const { s, id } = await fixture(t)
    let route!: Parameters<Host['webServer']['register']>[0]
    let removed = false
    const webServer: Host['webServer'] = {
      register(r) {
        route = r
        return () => {
          removed = true
        }
      },
    }
    const live = registerLive(fakeHost({ webServer }), s.db)
    t.after(() => {
      if (!removed) live.dispose()
    })
    assert.equal(route.auth, 'required')
    assert.equal(route.kind, 'exact')
    const request = new Request('http://localhost' + route.path)
    const peer = new AbortController()
    const owner = { principal: { kind: 'owner' }, signal: peer.signal }
    assert.equal((await route.resource(request)).status, 403)
    assert.equal(
      (
        await route.resource(request, {
          ...owner,
          principal: { kind: 'guest' },
        })
      ).status,
      403,
    )
    const response = await route.resource(request, owner)
    assert.match(response.headers.get('content-type')!, /text\/event-stream/)
    const reader = response.body!.getReader()
    const next = async (): Promise<LiveFrame> => {
      const { value } = await reader.read()
      const data = new TextDecoder().decode(value)
      assert.match(data, /^data: /)
      return JSON.parse(data.slice(6))
    }
    const ready = await next()
    assert(ready.type === 'ready')
    s.db.changed('demo')
    live.watch(ready.streamId, 'demo')
    s.db.changed('different')
    s.db.changed('demo')
    assert.deepEqual(await next(), { type: 'menu', session: 'demo' })
    const event = { sessionUpdate: 'cancelling' } as const
    const seq = s.db.append(id, event)
    s.db.recordActivity(id, event, seq, { session: 'demo', turn: 9 })
    assert.deepEqual(await next(), {
      type: 'activity',
      session: 'demo',
      chat: id,
      turn: 9,
      event: activity(seq),
    })
    peer.abort()
    assert.equal(s.db.live.listenerCount('frame'), 0)
    assert((await reader.read()).done)
    const other = await route.resource(request, {
      ...owner,
      signal: new AbortController().signal,
    })
    await other.body!.cancel()
    assert.equal(s.db.live.listenerCount('frame'), 0)
    const slow = await route.resource(request, {
      ...owner,
      signal: new AbortController().signal,
    })
    const buffer = slow.body!.getReader()
    const first = new TextDecoder().decode((await buffer.read()).value)
    live.watch(JSON.parse(first.slice(6)).streamId, 'demo')
    const large = {
      sessionUpdate: 'agent_message_chunk',
      childId: 'child',
      content: { type: 'text', text: 'x'.repeat(256 * 1024) },
    } as const
    for (let i = 0; i < 10; i++)
      s.db.live.emit('frame', {
        type: 'activity',
        chat: id,
        session: 'demo',
        event: { ...large, seq: i },
      })
    assert.equal(
      s.db.live.listenerCount('frame'),
      0,
      'a stalled reader should be disconnected',
    )
    await buffer.cancel()
    const active = await route.resource(request, {
      ...owner,
      signal: new AbortController().signal,
    })
    assert.equal(s.db.live.listenerCount('frame'), 1)
    live.dispose()
    assert.equal(s.db.live.listenerCount('frame'), 0)
    await active.body!.cancel()
    assert(removed)
  },
)

test('live delivery is push-only; reconnect repairs missing and racing sparse IDs once', async () => {
  const history = [activity(2)]
  const reads: number[] = []
  let hold: Promise<void> | undefined
  const rpc = (async (method: string, params: { after?: number }) => {
    if (method === 'menu') return { turnVersions: { 1: history.at(-1)!.seq } }
    assert.equal(method, 'turn')
    reads.push(params.after!)
    const snapshot = history.filter((e) => e.seq > params.after!)
    await hold
    return snapshot
  }) as Rpc
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  } as UiContext
  const bus = channel(ctx, 'a', rpc)
  const received: number[] = []
  const off = followActivity(
    bus,
    { turn: 1 },
    (page) => received.push(...page.map((e) => e.seq)),
    () => {},
  )
  const push = (seq: number, session = 'a') =>
    bus.receiveFrame({
      type: 'activity',
      chat: 'chat',
      session,
      turn: 1,
      event: activity(seq),
    })
  await tick()
  push(3, 'b')
  history.push(activity(7))
  push(7)
  push(7)
  assert.deepEqual(received, [2, 7])
  assert.deepEqual(reads, [0])
  const gate = Promise.withResolvers<void>()
  hold = gate.promise
  history.push(activity(12))
  bus.receiveFrame({ type: 'ready', streamId: randomUUID() })
  await tick()
  history.push(activity(18))
  push(18)
  gate.resolve()
  await tick()
  assert.deepEqual(received, [2, 7, 12, 18])
  assert.deepEqual(reads, [0, 7, 12])
  off()
  push(19)
  assert.deepEqual(received, [2, 7, 12, 18])
})

test('child push uses the replay cursor, even when the raw event IDs differ', async (t) => {
  const { s, id } = await fixture(t)
  s.db.append(id, activity(1))
  s.db.restore(id, [activity(1), activity(2), activity(3)], true)
  const frames: LiveFrame[] = []
  s.db.live.on('frame', (f) => frames.push(f))
  const child = { sessionUpdate: 'cancelling', childId: 'child' } as const
  const seq = s.db.append(id, child)
  s.db.recordActivity(id, child, seq, { session: 'demo', turn: 3 })
  const [pushed] = frames
  assert(pushed.type === 'activity')
  assert.equal(pushed.event.seq, seq)
  assert.equal(pushed.childSeq, s.db.history(id).at(-1)?.seq)
})

test('child reconnect drains filtered history pages before accepting concurrent frames', async () => {
  const reads: number[] = []
  const gate = Promise.withResolvers<void>()
  const rpc = (async (method: string, params: { after: number }) => {
    if (method === 'menu') return { turnVersions: {}, turns: [] }
    assert.equal(method, 'childEvents')
    reads.push(params.after)
    if (params.after === 0) return { events: [], more: true, after: 500 }
    if (params.after === 500)
      return { events: [activity(507)], more: false, after: 509 }
    if (params.after === 511) {
      await gate.promise
      return { events: [activity(513)], more: false, after: 513 }
    }
    return { events: [activity(518)], more: false, after: 518 }
  }) as Rpc
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  } as UiContext
  const bus = channel(ctx, 's', rpc)
  const received: number[] = []
  const off = followActivity(
    bus,
    { id: 'chat', childId: 'sub' },
    (page) => received.push(...page.map((e) => e.seq)),
    () => {},
  )
  const push = (childSeq: number, childId = 'sub') =>
    bus.receiveFrame({
      type: 'activity',
      chat: 'chat',
      session: 's',
      childSeq,
      event: { ...activity(childSeq + 100), childId },
    })
  await tick()
  push(511)
  push(512, 'sibling')
  bus.receiveFrame({ type: 'ready', streamId: randomUUID() })
  await tick()
  push(518)
  gate.resolve()
  await tick()
  push(518)
  assert.deepEqual(received, [507, 511, 513, 518])
  assert.deepEqual(reads, [0, 500, 511, 513])
  off()
})

test('trim frames remove trailing seqs live, update turnVersions and recover after offline trim', async () => {
  let history = [activity(2), activity(5), activity(8)]
  const rpc = (async (method: string, params: { after?: number }) => {
    if (method === 'menu')
      return {
        turns: history.length ? [1] : [],
        turnVersions: history.length ? { 1: history.at(-1)!.seq } : {},
      }
    assert.equal(method, 'turn')
    return history.filter((e) => e.seq > params.after!)
  }) as Rpc
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  } as UiContext
  const bus = channel(ctx, 'a', rpc)
  let received: number[] = []
  const off = followActivity(
    bus,
    { turn: 1 },
    (page) => {
      received = [...received, ...page.map((e) => e.seq)]
    },
    () => {},
    {
      trim: (seqs) => {
        const removed = new Set(seqs)
        received = received.filter((seq) => !removed.has(seq))
      },
      replace: (page) => {
        received = page.map((e) => e.seq)
      },
    },
  )
  await tick()
  assert.deepEqual(received, [2, 5, 8])

  // Partial live trim removes trailing seq 8 and updates turnVersions to 5.
  history = [activity(2), activity(5)]
  bus.receiveFrame({
    type: 'trim',
    session: 'a',
    turn: 1,
    seqs: [8],
    latest: 5,
  })
  assert.deepEqual(received, [2, 5])
  assert.equal(bus.get().turnVersions?.[1], 5)

  // Offline trim while disconnected: reconnect sees latest (2) < after (5) and replaces.
  history = [activity(2)]
  bus.receiveFrame({ type: 'ready', streamId: randomUUID() })
  await tick()
  await tick()
  assert.deepEqual(received, [2])
  assert.equal(bus.get().turnVersions?.[1], 2)

  // Full live trim clears turnVersions entry.
  history = []
  bus.receiveFrame({
    type: 'trim',
    session: 'a',
    turn: 1,
    seqs: [2],
    latest: undefined,
  })
  assert.deepEqual(received, [])
  assert.equal(bus.get().turnVersions?.[1], undefined)
  off()
})
