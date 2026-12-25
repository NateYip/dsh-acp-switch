import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import { streamStep } from '../src/host/stream-adapter.js'
import type { Answer, Event, LiveFrame, Publish } from '../src/shared/events.js'
import { fakeHost, fixture } from './fixture.js'

// Keep the ACP prompt pending until the test explicitly completes it.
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
  const frames: LiveFrame[] = []
  s.db.live.on('frame', (frame) => frames.push(frame))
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
    frames,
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
  'activity streams interleaved thought/text/tool live via SSE, and completion hands trailing reply to DSH native with trim',
  { timeout: 10000 },
  async (t) => {
    const { stream, first, emit, finish, gateway, activity, frames, cancel } =
      await start(t)
    emit(chunk('thought1', 'm1', true))
    emit(chunk('before tool', 'm1'))
    emit({ sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read' })
    emit(chunk('thought2', 'm2', true))
    emit(chunk('final ', 'm2'))
    emit(chunk('reply', 'm2'))
    // Late update for an already-seen tool must not clear trailing reply.
    emit({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'read',
      status: 'completed',
    })

    // While the prompt is still pending, all 7 events are already recorded in
    // exact chronological order and pushed over SSE for live rendering.
    assert.deepEqual(
      activity().map((e) => e.sessionUpdate),
      [
        'agent_thought_chunk',
        'agent_message_chunk',
        'tool_call',
        'agent_thought_chunk',
        'agent_message_chunk',
        'agent_message_chunk',
        'tool_call_update',
      ],
    )
    assert.equal(
      frames.filter((f) => f.type === 'activity' && f.turn === 7).length,
      7,
    )

    const answer = finish('final reply')
    const events = [(await first).value, ...(await Array.fromAsync(stream))]
    assert.deepEqual(events, [
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'thought2' },
      {
        type: 'block-end',
        index: 0,
        block: { type: 'reasoning', text: 'thought2' },
      },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'final ' },
      { type: 'text-delta', index: 1, text: 'reply' },
      {
        type: 'block-end',
        index: 1,
        block: { type: 'text', text: 'final reply' },
      },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    assert.deepEqual(await gateway, answer)
    assert.equal(cancel.mock.callCount(), 0)

    // Trailing thought2 + final reply are trimmed from activity, leaving the
    // interleaved work timeline intact and emitting a live SSE trim frame.
    assert.deepEqual(
      activity().map((e) => e.sessionUpdate),
      [
        'agent_thought_chunk',
        'agent_message_chunk',
        'tool_call',
        'tool_call_update',
      ],
    )
    const trim = frames.find((f) => f.type === 'trim')
    assert.ok(trim && trim.type === 'trim')
    assert.equal(trim.session, 'native')
    assert.equal(trim.turn, 7)
    assert.equal(trim.seqs.length, 3)
    assert.equal(trim.latest, activity().at(-1)?.seq)
  },
)

test(
  'pure text turn trims all activity on completion and emits latest=undefined',
  { timeout: 10000 },
  async (t) => {
    const { stream, first, emit, finish, gateway, activity, frames } =
      await start(t)
    emit(chunk('hello ', 'm1'))
    emit(chunk('world', 'm1'))
    assert.equal(activity().length, 2)
    const answer = finish('hello world')
    const events = [(await first).value, ...(await Array.fromAsync(stream))]
    assert.deepEqual(events, [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'hello ' },
      { type: 'text-delta', index: 0, text: 'world' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'hello world' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    assert.deepEqual(await gateway, answer)
    assert.deepEqual(activity(), [])
    const trim = frames.find((f) => f.type === 'trim')
    assert.ok(trim && trim.type === 'trim')
    assert.equal(trim.seqs.length, 2)
    assert.equal(trim.latest, undefined)
  },
)

test(
  'text followed by tool and end_turn keeps activity timeline without redundant fallback',
  { timeout: 10000 },
  async (t) => {
    const { stream, first, emit, finish, gateway, activity, frames } =
      await start(t)
    emit(chunk('Running check', 'm1'))
    emit({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Check' })
    const result = finish('Running check')
    const events = [(await first).value, ...(await Array.fromAsync(stream))]
    assert.deepEqual(events, [{ type: 'finish', reason: { kind: 'stop' } }])
    assert.deepEqual(await gateway, result)
    assert.deepEqual(
      activity().map((e) => e.sessionUpdate),
      ['agent_message_chunk', 'tool_call'],
    )
    assert.equal(frames.some((f) => f.type === 'trim'), false)
  },
)

test(
  'abort wakes a pending prompt even if ACP never acknowledges cancellation',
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

test('early return before finish rejects the gateway and keeps activity untrimmed', async (t) => {
  const { first, stream, emit, finish, gateway, cancel, activity, history } =
    await start(t)
  emit(chunk('partial'))
  finish('partial')
  assert.equal((await first).value.type, 'block-start')
  const rejected = assert.rejects(gateway, { key: 'error.gatewayIncomplete' })
  await stream.return(undefined)
  await rejected
  assert.equal(cancel.mock.callCount(), 0)
  assert.equal(activity().length, 1)
  assert.equal(history().length, 1)
})

test('prompt failure maps sign-in error, rejects the gateway without finish and preserves partial activity', async (t) => {
  const { first, emit, gateway, cancel, prompt, activity } = await start(t)
  emit(chunk('partial'))
  emit({ sessionUpdate: 'stop', stopReason: 'error' })
  const failure = Object.assign(new Error('login'), { code: -32000 })
  const rejected = assert.rejects(gateway, failure)
  prompt.reject(failure)
  await assert.rejects(first, { key: 'error.signInAgain' })
  await rejected
  assert.deepEqual(
    activity().map((e) => e.sessionUpdate),
    ['agent_message_chunk', 'stop'],
  )
  assert.equal(cancel.mock.callCount(), 0)
})

test('reasoning alone gets a localized fallback without changing the gateway answer', async (t) => {
  const { stream, first, emit, finish, gateway, activity } = await start(t)
  emit(chunk('reason', 'm1', true))
  emit(chunk(''))
  const result = finish('')
  const events = [(await first).value, ...(await Array.fromAsync(stream))]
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
