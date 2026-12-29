import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Service } from '../src/core/service.js'
import { Children } from '../src/infrastructure/acp/children.js'
import {
  flatToolEntries,
  isRedundantPathInput,
  project,
  sanitizeTerminalText,
  visibleLocations,
} from '../src/ui/adapters/project-events.js'
import { fixture } from './fixture.js'
import type { StoredEvent } from '../src/shared/events.js'

test('clientInfo includes title, systemPrompt passes through and enforces capability checks', async (t) => {
  const { s, id } = await fixture(t, {
    systemPrompt: { mode: 'override', text: 'You are terse.' },
  })
  const res = await s.prompt(id, { text: 'inspect-session' })
  const info = JSON.parse(res.answer)
  assert.equal(info.clientInfo.title, 'DSH ACP Switch')
  assert.equal(info.clientCapabilities.fs.readTextFile, true)
  assert.equal(info.clientCapabilities.fs.writeTextFile, true)
  assert.equal(info.clientCapabilities.terminal, true)
  assert.deepEqual(info.systemPrompt, {
    mode: 'override',
    content: [{ type: 'text', text: 'You are terse.' }],
  })

  // Agent supporting only append must reject override.
  const cwd = mkdtempSync(join(tmpdir(), 'acp-sp-'))
  const s2 = new Service(cwd)
  t.after(() => s2.dispose())
  const appendOnly = await s2.call('add', {
    name: 'AppendOnly',
    command: process.execPath,
    args: [
      '--import',
      import.meta.resolve('tsx'),
      resolve('tests/agent.ts'),
      'append-only',
    ],
    systemPrompt: { mode: 'override', text: 'Denied' },
  })
  await assert.rejects(
    s2.call('new', { agent: appendOnly.id, cwd }),
    /覆盖模式系统提示词/,
  )

  // Minimal agent without systemPrompt capability must reject append too.
  const s3 = new Service(cwd)
  t.after(() => s3.dispose())
  const minimal = await s3.call('add', {
    name: 'MinimalSP',
    command: process.execPath,
    args: [
      '--import',
      import.meta.resolve('tsx'),
      resolve('tests/agent.ts'),
      'minimal',
    ],
    systemPrompt: { mode: 'append', text: 'Denied' },
  })
  await assert.rejects(
    s3.call('new', { agent: minimal.id, cwd }),
    /系统提示词/,
  )
})

test('explicit type=agent auth method succeeds and -32002 on close/delete is idempotent', async (t) => {
  const { s, call, a, cwd } = await fixture(t)
  await call('login', { methodId: 'explicit-agent' })

  // The agent forgets a previously active session. A never-opened ID would
  // short-circuit end() before the wire request.
  const row = await call('open', { sid: 'missing-session', mode: 'resume' })
  const link = await s.link(a.id, cwd).ready
  assert.equal(link.active.get(row.sid), row.id)
  const requests = t.mock.method(link, 'request')
  await call('close', { id: row.id })
  assert.ok(!link.active.has(row.sid))
  await call('delete', { id: row.id })
  assert.deepEqual(requests.mock.calls.map((c) => c.arguments[0]), [
    'session/close',
    'session/delete',
  ])
})

test('fs/read_text_file and terminal/output return -32002 for missing resources', async (t) => {
  const { s, id, call, question } = await fixture(t)
  const turn = s.prompt(id, { text: 'missing-file-and-terminal' })
  const q = await question()
  assert.equal(q.kind, 'local')
  await call('answer', { request: q.id, action: 'accept' })
  const result = await turn
  const codes = JSON.parse(result.answer)
  assert.equal(codes.readCode, -32002)
  assert.equal(codes.termCode, -32002)
})

test('sensitive write target flags approval question with sensitiveTarget', async (t) => {
  const { s, id, call, question } = await fixture(t)
  const turn = s.prompt(id, { text: 'risky-write' })
  const q = await question()
  assert.equal(q.kind, 'local')
  assert.equal(q.sensitiveTarget, true)
  assert.ok(!q.outsideRoot)
  await call('answer', { request: q.id, action: 'decline' })
  const result = await turn
  assert.equal(result.answer, 'denied')
})

test('subagent tracks error payload, current_mode_update and inherited additionalDirectories', async (t) => {
  const { s, id, row, a, cwd } = await fixture(t, {
    additionalDirectories: ['/tmp'],
  })
  const res = await s.prompt(id, { text: 'child-error-mode' })
  assert.equal(res.answer, 'child-error-done')
  const link = s.link(a.id, cwd)
  const list = link.children.list(row.sid, link.agent.additionalDirectories)
  assert.equal(list.length, 1)
  assert.equal(list[0].mode, 'architect')
  assert.deepEqual(list[0].error, { code: -32001, message: 'subagent boom' })
  assert.deepEqual(list[0].effectiveAdditionalDirectories, ['/tmp'])
})

test('replayed child directories remain visible but never become live roots', () => {
  const tree = new Children()
  tree.patch(
    'root',
    {
      sessionId: 'child-a',
      cwd: '/workspace/a',
      additionalDirectories: ['/extra/a'],
    },
    true,
  )
  tree.patch('child-a', { sessionId: 'child-b' }, true)
  const [recorded, nested] = tree.list('root', ['/root-extra'])
  assert.equal(recorded.cwd, '/workspace/a')
  assert.deepEqual(recorded.additionalDirectories, ['/extra/a'])
  assert.deepEqual(nested.effectiveAdditionalDirectories, ['/root-extra'])
  const roots = () => tree.roots('child-b', '/workspace', ['/root-extra'])
  assert.deepEqual(roots(), ['/workspace', '/root-extra'])

  tree.patch('root', { sessionId: 'child-a', cwd: '/live' }, false)
  assert.deepEqual(roots(), ['/live', '/root-extra'])
  tree.patch(
    'root',
    { sessionId: 'child-a', additionalDirectories: ['/shared'] },
    false,
  )
  assert.deepEqual(roots(), ['/live', '/shared'])
  tree.patch(
    'child-a',
    { sessionId: 'child-b', additionalDirectories: [] },
    false,
  )
  assert.deepEqual(roots(), ['/live'])
  tree.patch(
    'child-a',
    { sessionId: 'child-b', additionalDirectories: null },
    false,
  )
  tree.patch('root', { sessionId: 'child-a', cwd: null }, false)
  assert.deepEqual(roots(), ['/workspace', '/shared'])
})

test('tool_call_update preserves existing fields when updated with null or undefined', () => {
  const events: StoredEvent[] = [
    {
      seq: 1,
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'Read file',
      name: 'fs_read',
      kind: 'read',
      status: 'in_progress',
      rawInput: { path: 'a.ts' },
      rawOutput: { lines: 10 },
      locations: [{ path: 'a.ts', line: 1 }],
    },
    {
      seq: 2,
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      title: null,
      name: null,
      kind: null,
      status: 'completed',
      rawInput: null,
      rawOutput: undefined,
      locations: null,
    } as unknown as StoredEvent,
  ]
  const { items } = project(events)
  assert.equal(items.length, 1)
  const item = items[0]
  assert.equal(item.sessionUpdate, 'tool_call_update')
  assert.equal(item.title, 'Read file')
  assert.equal(item.name, 'fs_read')
  assert.equal(item.kind, 'read')
  assert.equal(item.status, 'completed')
  assert.deepEqual(item.rawInput, { path: 'a.ts' })
  assert.deepEqual(item.rawOutput, { lines: 10 })
  assert.deepEqual(item.locations, [{ path: 'a.ts', line: 1 }])
})

test('sanitizeTerminalText neutralizes ANSI CSI/OSC and non-whitespace control characters', () => {
  const dirty =
    '\u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007 ' +
    '\u001b[31mred\u001b[0m\tline1\nline2\u0000\u0007\u007f'
  assert.equal(sanitizeTerminalText(dirty), 'link red\tline1\nline2')
})

test('tool helpers deduplicate diff locations, hide redundant path inputs, and flatten simple payloads', () => {
  assert.deepEqual(
    visibleLocations(
      [
        { path: '/repo/a.ts', line: 1 },
        { path: '/repo/b.ts', line: 2 },
      ],
      [{ type: 'diff', path: '/repo/a.ts', oldText: 'a', newText: 'b' }],
    ),
    [{ path: '/repo/b.ts', line: 2 }],
  )
  assert.equal(
    isRedundantPathInput({ path: '/repo/a.ts' }, [{ path: '/repo/a.ts', line: 1 }]),
    true,
  )
  assert.equal(
    isRedundantPathInput(
      { path: '/repo/a.ts', offset: 2 },
      [{ path: '/repo/a.ts', line: 1 }],
    ),
    false,
  )
  assert.deepEqual(flatToolEntries({ totalMatches: 39, truncated: false }), [
    ['totalMatches', '39'],
    ['truncated', 'false'],
  ])
  assert.equal(flatToolEntries({ nested: { a: 1 } }), null)
  assert.equal(flatToolEntries({ text: 'line1\nline2' }), null)
})
