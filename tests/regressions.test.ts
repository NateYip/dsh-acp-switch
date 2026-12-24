import test from 'node:test'
import assert from 'node:assert/strict'
import { TerminalOutput } from '../src/infrastructure/acp/terminal-output.js'
import { Interactions } from '../src/core/interaction.js'
import { parseCall } from '../src/shared/contracts.js'
import { fileRef } from '../src/host/references.js'
import { fixture, fakeHost } from './fixture.js'
import { NativeBridge } from '../src/host/bridge.js'
import { streamStep } from '../src/host/stream-adapter.js'
import type { StreamEvent } from '../src/host/dsh.js'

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
