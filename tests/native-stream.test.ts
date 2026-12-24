import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import { streamStep } from '../src/host/stream-adapter.js'
import type { Answer, Event, Publish } from '../src/shared/events.js'
import { fakeHost, fixture } from './fixture.js'

// Keep the ACP prompt pending until the test explicitly completes it. A
// successful read before resolve() proves delivery without a timing heuristic.
async function start(t: TestContext) {
  const { s, row } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const controller = new AbortController()
  const request = {
    ...Promise.withResolvers<Answer>(),
    session: 'native',
    requestId: 'gateway',
  }
  const ready = Promise.withResolvers<Publish>()
  const prompt = Promise.withResolvers<Answer>()
  const invoke: typeof s.prompt = (
    id,
    _,
    gateway,
    timeout,
    publish,
    requestId,
  ) => {
    assert.equal(id, row.id)
    assert.equal(gateway, true)
    assert.equal(requestId, request.requestId)
    assert.equal(timeout, 300000)
    assert.ok(publish)
    ready.resolve(publish)
    return prompt.promise
  }
  t.mock.method(s, 'prompt', invoke)
  const cancel = t.mock.method(s, 'cancel', () => {})
  const record = t.mock.method(s.db, 'recordActivity')
  const stream = streamStep(bridge, request.session, {
    row: { ...row, session: request.session, previous: null },
    turn: 7,
    signal: controller.signal,
    request,
    input: [
      { source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] },
    ],
  })
  const first = stream.next()
  const publish = await ready.promise
  const emit = (event: Event) => publish(event, s.db.append(row.id, event))
  const finish = (
    answer: string,
    stopReason: Answer['stopReason'] = 'end_turn',
  ) => {
    const result = {
      answer,
      stopReason,
      requestId: request.requestId,
      conversationId: row.id,
    }
    prompt.resolve(result)
    return result
  }
  return {
    stream,
    first,
    emit,
    finish,
    prompt,
    controller,
    cancel,
    record,
    gateway: request.promise,
    activity: () => s.db.details(request.session, 7),
    history: () => s.db.events(row.id),
  }
}

function chunk(text: string, messageId = 'm1', thought = false): Event {
  return {
    sessionUpdate: thought ? 'agent_thought_chunk' : 'agent_message_chunk',
    messageId,
    content: { type: 'text', text },
  }
}

test(
  'DSH receives reasoning, message boundaries and text before the ACP prompt settles',
  { timeout: 10000 },
  async (t) => {
    const { stream, first, emit, finish, gateway, activity, history, cancel } =
      await start(t)
    emit(chunk('think', 'm1', true))
    assert.deepEqual((await first).value, {
      type: 'block-start',
      index: 0,
      blockType: 'reasoning',
    })
    assert.deepEqual((await stream.next()).value, {
      type: 'reasoning-delta',
      index: 0,
      text: 'think',
    })
    emit(chunk('one'))
    assert.deepEqual((await stream.next()).value, {
      type: 'block-end',
      index: 0,
      block: { type: 'reasoning', text: 'think' },
    })
    assert.deepEqual((await stream.next()).value, {
      type: 'block-start',
      index: 1,
      blockType: 'text',
    })
    assert.deepEqual((await stream.next()).value, {
      type: 'text-delta',
      index: 1,
      text: 'one',
    })
    emit(chunk('two', 'm2'))
    assert.deepEqual((await stream.next()).value, {
      type: 'block-end',
      index: 1,
      block: { type: 'text', text: 'one' },
    })
    assert.deepEqual((await stream.next()).value, {
      type: 'block-start',
      index: 2,
      blockType: 'text',
    })
    assert.deepEqual((await stream.next()).value, {
      type: 'text-delta',
      index: 2,
      text: 'two',
    })
    assert.deepEqual(activity(), [])
    assert.equal(history().length, 3)
    emit({ sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read' })
    assert.deepEqual((await stream.next()).value, {
      type: 'block-end',
      index: 2,
      block: { type: 'text', text: 'two' },
    })
    assert.deepEqual(
      activity().map((e) => e.sessionUpdate),
      ['tool_call'],
    )
    const answer = finish('onetwo')
    assert.deepEqual((await stream.next()).value, {
      type: 'finish',
      reason: { kind: 'stop' },
    })
    await stream.return(undefined)
    assert.deepEqual(await gateway, answer)
    assert.equal(cancel.mock.callCount(), 0)
  },
)

test(
  'slow reader drains multiple pages before completion, without child leakage or repeated activity',
  { timeout: 10000 },
  async (t) => {
    const { stream, first, emit, finish, gateway, activity, record } =
      await start(t)
    const texts = Array.from({ length: 1100 }, (_, i) => `${i},`)
    for (const [i, text] of texts.entries()) {
      if (i === 60) emit({ ...chunk('child'), childId: 'child' })
      if (i === 540) emit({ sessionUpdate: 'plan', entries: [] })
      emit(chunk(text))
    }
    assert.equal((await first).value.type, 'block-start')
    for (const [i, text] of texts.entries()) {
      if (i === 540) {
        assert.deepEqual((await stream.next()).value, {
          type: 'block-end',
          index: 0,
          block: { type: 'text', text: texts.slice(0, i).join('') },
        })
        assert.deepEqual((await stream.next()).value, {
          type: 'block-start',
          index: 1,
          blockType: 'text',
        })
      }
      assert.deepEqual((await stream.next()).value, {
        type: 'text-delta',
        index: i < 540 ? 0 : 1,
        text,
      })
    }
    // A second burst fills the buffer again and closes while it is full.
    const burst = texts.slice(0, 100)
    for (const text of burst) emit(chunk(text))
    const result = finish(texts.join('') + burst.join(''), 'max_tokens')
    const rest = await Array.fromAsync(stream)
    assert.deepEqual(rest, [
      ...burst.map((text) => ({ type: 'text-delta', index: 1, text })),
      {
        type: 'block-end',
        index: 1,
        block: {
          type: 'text',
          text: texts.slice(540).join('') + burst.join(''),
        },
      },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ])
    assert.deepEqual(await gateway, result)
    assert.equal(record.mock.callCount(), 2)
    assert.deepEqual(
      activity().map((e) => [e.sessionUpdate, e.childId]),
      [
        ['agent_message_chunk', 'child'],
        ['plan', undefined],
      ],
    )
  },
)

test(
  'abort wakes a pending read even if ACP never acknowledges cancellation',
  { timeout: 10000 },
  async (t) => {
    const { first, controller, cancel, prompt, gateway } = await start(t)
    const reason = new Error('stopped')
    const rejected = assert.rejects(gateway, reason)
    controller.abort(reason)
    await assert.rejects(first, reason)
    await rejected
    assert.equal(cancel.mock.callCount(), 1)
    prompt.reject(new Error('late cancellation'))
  },
)

test('early return cancels a live prompt once, rejects the gateway and keeps partial history', async (t) => {
  const { first, stream, emit, gateway, cancel, prompt, activity, history } =
    await start(t)
  emit(chunk('partial'))
  await first
  assert.equal((await stream.next()).value.type, 'text-delta')
  const rejected = assert.rejects(gateway, { key: 'error.gatewayIncomplete' })
  await stream.return(undefined)
  await rejected
  assert.equal(cancel.mock.callCount(), 1)
  emit(chunk('late'))
  prompt.reject(new Error('late failure'))
  assert.deepEqual(activity(), [])
  assert.equal(history().length, 2)
})

test('abort between block-start and delta discards buffered chunks', async (t) => {
  const { first, stream, emit, gateway, controller, cancel, finish } =
    await start(t)
  emit(chunk('partial'))
  emit(chunk('queued'))
  assert.equal((await first).value.type, 'block-start')
  const rejected = assert.rejects(gateway, { name: 'AbortError' })
  controller.abort()
  await assert.rejects(stream.next(), { name: 'AbortError' })
  await rejected
  assert.equal(cancel.mock.callCount(), 1)
  finish('', 'cancelled')
})

test('prompt failure drains pending deltas, maps sign-in error and rejects the gateway without finish', async (t) => {
  const { first, stream, emit, gateway, cancel, prompt, activity } =
    await start(t)
  emit(chunk('partial'))
  emit({ sessionUpdate: 'stop', stopReason: 'error' })
  const failure = Object.assign(new Error('login'), { code: -32000 })
  const rejected = assert.rejects(gateway, failure)
  prompt.reject(failure)
  await first
  assert.deepEqual((await stream.next()).value, {
    type: 'text-delta',
    index: 0,
    text: 'partial',
  })
  assert.equal((await stream.next()).value.type, 'block-end')
  await assert.rejects(stream.next(), { key: 'error.signInAgain' })
  await rejected
  assert.deepEqual(
    activity().map((e) => e.sessionUpdate),
    ['stop'],
  )
  assert.equal(cancel.mock.callCount(), 0)
})

test('reasoning alone gets a localized fallback without changing the gateway answer', async (t) => {
  const { stream, first, emit, finish, gateway, activity } = await start(t)
  emit(chunk('reason', 'm1', true))
  emit(chunk(''))
  const result = finish('')
  await first
  const events = await Array.fromAsync(stream)
  assert.deepEqual(events.slice(-4), [
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: '本轮已结束。' },
    {
      type: 'block-end',
      index: 1,
      block: { type: 'text', text: '本轮已结束。' },
    },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.deepEqual(activity(), [])
  assert.deepEqual(await gateway, result)
})

test('empty max_tokens uses the stop reason; a consumer error at finish still rejects the gateway', async (t) => {
  const { stream, first, finish, gateway, cancel } = await start(t)
  finish('', 'max_tokens')
  assert.equal((await first).value.type, 'block-start')
  assert.deepEqual((await stream.next()).value, {
    type: 'text-delta',
    index: 0,
    text: 'ACP · max_tokens',
  })
  assert.equal((await stream.next()).value.type, 'block-end')
  assert.deepEqual((await stream.next()).value, {
    type: 'finish',
    reason: { kind: 'max-tokens' },
  })
  const failure = new Error('consumer failed')
  const rejected = assert.rejects(gateway, failure)
  await assert.rejects(stream.throw(failure), failure)
  await rejected
  assert.equal(cancel.mock.callCount(), 0)
})
