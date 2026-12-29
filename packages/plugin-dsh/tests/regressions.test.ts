import test from 'node:test'
import assert from 'node:assert/strict'
import type { AgentCancelCause } from '@deepseek-ai/dsh-agent'
import { TerminalOutput } from '../src/infrastructure/acp/terminal-output.js'
import { Interactions } from '../src/core/interaction.js'
import { parseCall } from '../src/shared/contracts.js'
import { fileRef } from '../src/host/references.js'
import { fixture, fakeHost } from './fixture.js'
import { NativeBridge } from '../src/host/bridge.js'
import { Adapter, streamStep } from '../src/host/stream-adapter.js'
import { TurnManager } from '../src/core/turn-manager.js'
import type { Agent, StreamEvent } from '../src/host/dsh.js'
import type { Link } from '../src/infrastructure/acp/link.js'
import type { Storage } from '../src/infrastructure/storage/index.js'

test(
  'a silent ACP peer does not hold the request open past its deadline',
  { timeout: 5000 },
  async (t) => {
    const { s, a, cwd, row } = await fixture(t)
    const link = s.link(a.id, cwd)
    await assert.rejects(
      link.request(
        'session/prompt',
        { sessionId: row.sid, prompt: [{ type: 'text', text: 'wait' }] },
        40,
      ),
      { code: -32800 },
    )
    await link.conn.agent.notify('session/cancel', { sessionId: row.sid })
    assert.equal(
      (await link.request('session/list', { cwd })).sessions[0].sessionId,
      'remote',
    )
  },
)
test('stdout and stderr decode split UTF-8 independently and truncate on byte boundaries', () => {
  const out = new TerminalOutput(7)
  const word = Buffer.from('中'),
    face = Buffer.from('🌟')
  out.write('stdout', word.subarray(0, 1))
  out.write('stderr', face.subarray(0, 2))
  assert.equal(out.snapshot().output, '')
  out.write('stdout', word.subarray(1))
  out.write('stderr', face.subarray(2))
  assert.deepEqual(out.snapshot(), { output: '中🌟', truncated: false })
  out.write('stdout', Buffer.from('ab'))
  out.end()
  assert.deepEqual(out.snapshot(), { output: '🌟ab', truncated: true })
})
test('form answers enforce ACP patterns, formats, unique choices and strict keys', async () => {
  const interactions = new Interactions()
  const pending = interactions.ask('elicitation', {
    mode: 'form',
    message: '选择',
    sessionId: 's',
    requestedSchema: {
      type: 'object',
      required: ['code', 'modes'],
      properties: {
        code: { type: 'string', pattern: '^[A-Z]{2}$' },
        day: { type: 'string', format: 'date' },
        modes: {
          type: 'array',
          items: {
            anyOf: [
              { const: 'dev', title: '开发' },
              { const: 'prod', title: '生产' },
            ],
          },
        },
      },
    },
  })
  const id = interactions.items()[0].id
  const submit = (content: Record<string, string | string[]>) =>
    interactions.answer(id, { action: 'accept', content })
  const valid = { code: 'AB', day: '2026-01-01', modes: ['dev'] }
  const cases: Record<string, string | string[]>[] = [
    { code: '12' },
    { day: '2026-02-30' },
    { modes: ['dev', 'dev'] },
    { modes: ['other'] },
    { extra: 'x' },
  ]
  for (const invalid of cases)
    assert.throws(() => submit({ ...valid, ...invalid }), /格式/)
  submit(valid)
  assert.deepEqual(await pending, { action: 'accept', content: valid })
})
test('RPC validation rejects malformed calls and keeps boolean values intact', () => {
  const config = {
    id: 'chat',
    session: 's',
    revision: 'rev',
    configId: 'feature',
    value: false,
  }
  assert.deepEqual(parseCall('config', config), ['config', config])
  assert.throws(() => parseCall('config', { ...config, value: 42 }))
  assert.throws(() => parseCall('config', { ...config, modeId: 'mode' }))
  assert.throws(() => parseCall('toString', {}))
})
test('file classification respects source extensions, containers and MIME lookup', () => {
  assert.equal(fileRef('/work/a.ts').kind, 'text')
  assert.equal(fileRef('/work/a.webp').kind, 'image')
  assert.equal(fileRef('/work/a.webm').mime, 'audio/webm')
  assert.equal(fileRef('/work/a.pdf').kind, 'binary')
})
test('native streaming emits a single text block and indexes tool updates for the right turn', async (t) => {
  const { s, row } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const events: StreamEvent[] = []
  for await (const event of streamStep(bridge, 's', {
    row: { ...row, session: 's', previous: null },
    turn: 7,
    signal: new AbortController().signal,
    input: [
      { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] },
    ],
  }))
    events.push(event)
  assert.deepEqual(
    events.map((e) => e.type),
    ['block-start', 'text-delta', 'text-delta', 'block-end', 'finish'],
  )
  assert.deepEqual(events[3], {
    type: 'block-end',
    index: 0,
    block: { type: 'text', text: 'Echo hello' },
  })
  assert.deepEqual(
    s.db.details('s', 7).map((e) => e.sessionUpdate),
    ['tool_call', 'tool_call_update', 'turn_changes'],
  )
  assert.deepEqual(s.db.details('s', 8), [])
})

test('adapter advertises pass-through contextWindow for resolveModel without polluting prepareCall', async (t) => {
  const { s } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const adapter = new Adapter(bridge)
  const resolved = await adapter.resolveModel('acp-switch', 'ACP · Cursor')
  assert.equal(Number.isInteger(resolved.context?.contextWindow), true)
  assert.ok((resolved.context?.contextWindow ?? 0) >= 1_000_000)

  const prepared = await adapter.prepareCall('acp-switch', 'ACP · Cursor')
  assert.equal('context' in prepared.model, false)
})

test('queued inbox messages report exact busyReason, block bind with error.busyQueue, and recover via reset and reconnect', async (t) => {
  const { s, a, cwd } = await fixture(t)
  let selection = { provider: 'deepseek', model: 'deepseek-chat' }
  const nextTurn: unknown[] = []
  const nextStep: unknown[] = []
  const cancellations: AgentCancelCause[] = []
  const agent: Agent = {
    id: 'sess-1',
    session: { sessionId: 'sess-1' },
    status: 'idle',
    inbox: {
      nextTurn,
      nextStep,
      clear() {
        nextTurn.length = 0
        nextStep.length = 0
      },
    },
    cancel(cause) {
      cancellations.push(cause)
      nextTurn.length = 0
      nextStep.length = 0
    },
    model: {
      current: () => selection,
      select(next) {
        selection = next
      },
    },
  }
  const agents = new Map<string, Agent>([['sess-1', agent]])
  const bridge = new NativeBridge(
    fakeHost({
      llm: { registerAdapter() {} },
      on() {},
      agents,
      workingDirectory: { get: () => cwd, host: () => undefined },
      sessionController: {
        resolveAgent: async (id) => ({ agent: agents.get(id) }),
        prompt: async () => {},
      },
    }),
    s,
  )

  await bridge.call('bind', { session: 'sess-1', agent: a.id })
  const connectedMenu = await bridge.call('menu', { session: 'sess-1' })
  assert.equal(connectedMenu.connectionState, 'connected')
  assert.equal(connectedMenu.busy, false)
  assert.equal(connectedMenu.busyReason, null)

  // Simulate a returned message left in inbox after a failed pre-step while DSH is idle.
  nextTurn.push({ id: 'msg-1', text: 'stuck' })
  const queuedMenu = await bridge.call('menu', { session: 'sess-1' })
  assert.equal(queuedMenu.busy, true)
  assert.equal(queuedMenu.busyReason, 'queued')
  assert.equal(queuedMenu.queuedCount, 1)
  assert.equal(queuedMenu.dshStatus, 'idle')

  await assert.rejects(
    bridge.call('bind', { session: 'sess-1', agent: '' }),
    { key: 'error.busyQueue' },
  )

  await bridge.call('reset', { session: 'sess-1', disconnect: true })
  assert.deepEqual(cancellations, [{ kind: 'user' }])
  assert.equal(nextTurn.length, 0)
  const resetMenu = await bridge.call('menu', { session: 'sess-1' })
  assert.equal(resetMenu.busy, false)
  assert.equal(resetMenu.busyReason, null)
  assert.equal(resetMenu.connectionState, 'disconnected')

  // Reconnect restores the ACP link and session cleanly.
  await bridge.call('reconnect', { session: 'sess-1' })
  const reconnectedMenu = await bridge.call('menu', { session: 'sess-1' })
  assert.equal(reconnectedMenu.connectionState, 'connected')
  assert.equal(reconnectedMenu.active, true)

  // Switching back to native now succeeds cleanly.
  await bridge.call('bind', { session: 'sess-1', agent: '' })
  assert.deepEqual(selection, { provider: 'deepseek', model: 'deepseek-chat' })
})

test('cancelling TurnManager before link.ready immediately releases busy instead of hanging', async () => {
  const row = {
    id: 'chat-prestart',
    agent: 'cursor',
    cwd: '/tmp',
    sid: 'sid-prestart',
    title: 'Test',
    updated: Date.now(),
    meta: '{}',
  }
  const db = {
    get: () => row,
    linked: () => 'sess-prestart',
    changed: () => {},
    append: () => 1,
    draft: () => {},
    setTitle: () => {},
    touch: () => {},
  } as unknown as Storage
  const neverReady = new Promise<Link>(() => {})
  const link = {
    ready: neverReady,
    questions: { cancel: () => {} },
    tools: { close: () => {} },
    isolate: () => {},
  } as unknown as Link
  const manager = new TurnManager(db, () => link)
  const pending = manager.prompt(row.id, { text: 'hello' }, false, 60_000)
  assert.equal(manager.busy.has(row.id), true)
  manager.cancel(row)
  await assert.rejects(pending, { key: 'error.cancelled' })
  assert.equal(manager.busy.has(row.id), false)
})
