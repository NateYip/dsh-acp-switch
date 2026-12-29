import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { Service } from '../src/core/service.js'
import { NativeBridge } from '../src/host/bridge.js'
import { planHandoff, buildWatermark } from '../src/host/context-handoff.js'
import type { HistoryMessage, Message } from '../src/host/dsh.js'
import { historyTools } from '../src/host/history-tools.js'
import { streamStep } from '../src/host/stream-adapter.js'
import type { Event } from '../src/shared/events.js'
import { openSessionHistory } from '../src/infrastructure/acp/session-history.js'
import { fakeHost } from './fixture.js'

function harness(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'history-dsh-'))
  const service = new Service(cwd, undefined, openSessionHistory)
  t.after(async () => {
    await service.dispose()
    rmSync(cwd, { recursive: true, force: true })
  })
  const session = 'test'
  const messages: HistoryMessage[] = []
  const prefs = { sync: true, details: true, cwd }
  const owner = {
    id: session,
    session: { header: { origin: 'root' }, deriveMessages: () => messages },
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => ({ provider: 'native', model: 'test' }),
      select() {},
    },
  }
  const host = fakeHost({
    agents: new Map([[session, owner]]),
    sessionController: {
      resolveAgent: async () => ({ agent: owner }),
      prompt: async () => {},
    },
    workingDirectory: { get: () => prefs.cwd, host: () => null },
    llm: { registerAdapter() {} },
    on() {},
  })
  const bridge = new NativeBridge(
    host,
    service,
    () => prefs.sync,
    () => prefs.details,
  )
  const tools = historyTools(bridge)
  const signal = new AbortController().signal
  const call = async (name: string, args: unknown) =>
    JSON.parse(
      await tools
        .find((tool) => tool.name === `acp_history_${name}`)!
        .execute(args, { signal, agent: owner }),
    )
  let turn = 0
  async function run(agent: string, text: string) {
    await bridge.bind({ session, agent })
    const row = bridge.current(session)!
    const user: Message = {
      id: `user-${++turn}`,
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
    }
    messages.push({ ...user, role: 'user' })
    let reply = ''
    for await (const event of streamStep(
      bridge,
      session,
      { row, input: [user], signal, turn },
      messages,
    ))
      if (event.type === 'text-delta') reply += event.text
    messages.push({
      role: 'assistant',
      id: `reply-${turn}`,
      source: {
        provider: 'acp-switch',
        model: 'ACP · ' + service.db.agent(agent).name,
      },
      content: reply,
    })
    return { row, reply }
  }
  return { cwd, service, session, owner, prefs, bridge, run, messages, call }
}

test('empty load replaces replay without losing native turns or subsequent history pages', (t) => {
  const {
    service: { db },
    cwd,
    session,
  } = harness(t)
  const { id } = db.create('agent', cwd, 'chat')
  const other = db.create('agent', cwd, 'other')
  const notice = (message: string) =>
    ({ sessionUpdate: 'notice', message }) as const
  const original = notice('original')
  const seq = db.append(id, original)
  db.recordActivity(id, original, seq, { session, turn: 1 })
  db.restore(id, [notice('snapshot')], true)
  db.restore(id, [], false)
  assert.deepEqual(db.history(id), [{ ...notice('snapshot'), seq: 1 }])

  db.restore(id, [], true)
  assert.deepEqual(db.history(id), [])
  assert.deepEqual(db.events(id), [{ ...original, seq }])
  assert.deepEqual(db.details(session, 1), [{ ...original, seq }])

  for (let i = 1; i <= 500; i++) db.append(id, notice(String(i)))
  db.append(other.id, notice('unrelated'))
  db.restore(id, [notice('resumed')], false)
  const first = db.history(id)
  assert.equal(first.length, 500)
  assert.deepEqual(first[0], { ...notice('1'), seq: 1 })
  assert.deepEqual(first.at(-1), { ...notice('500'), seq: 500 })
  assert.deepEqual(db.history(id, first.at(-1)!.seq), [
    { ...notice('resumed'), seq: 502 },
  ])
  assert.deepEqual(db.history(id, 502), [])
})

test('handoff and history tools only show removals for visible plans in the originating ACP chat', async (t) => {
  const { service, cwd, session, messages, run, call } = harness(t)
  const { db } = service
  const a = db.create('source', cwd, 'a')
  const b = db.create('source', cwd, 'b')
  function record(chat: string, event: Event) {
    const turn = messages.length + 1
    const id = `request-${turn}`
    messages.push({ role: 'user', id, content: id })
    const seq = db.append(chat, event)
    db.recordActivity(chat, event, seq, { session, turn })
    db.linkHandoffActivity(session, id, 'same model', [seq])
  }
  const remove = { sessionUpdate: 'plan_removed', planId: 'p' } as const
  record(a.id, {
    sessionUpdate: 'plan_update',
    plan: { type: 'markdown', planId: 'p', content: 'Review build' },
  })
  record(b.id, remove)
  record(a.id, { ...remove, planId: 'unknown' })
  const removals = async () =>
    (await call('search', { query: 'Removed:' })).items
  assert.deepEqual(await removals(), [])
  record(a.id, remove)
  record(a.id, remove)
  assert.equal((await removals()).length, 1)

  const target = await service.call('add', {
    name: 'target',
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), resolve('tests/agent.ts')],
  })
  const { reply } = await run(target.id, 'continue')
  assert.match(reply, /Review build[\s\S]*request-4[\s\S]*Removed: p/)
  assert.equal(reply.match(/Removed:/g)?.length, 1)
})

test('DSH binds A → B → A: stdio reads complete output and diff, native search sees no recursive tool results', async (t) => {
  const { service, run, bridge, call, session, messages, prefs, owner } =
    harness(t)
  const add = (name: string) =>
    service.call('add', {
      name,
      command: process.execPath,
      args: [resolve('../../examples/standalone/agent.mjs')],
    })
  const a = await add('first'),
    b = await add('second')
  const first = await run(a.id, 'run build')
  const second = await run(b.id, 'run build')
  const back = await run(a.id, 'continue')
  assert.equal(first.row.id, back.row.id)
  const expected = '日志📝'.repeat(8000) + 'BUILD_FAILED' + 'end'.repeat(10000)
  for (const { row } of [second, back]) {
    const events = service.db.history(row.id)
    const read = events.find(
      (e) => e.sessionUpdate === 'tool_call_update' && e.toolCallId === '2',
    )
    assert.ok(read?.sessionUpdate === 'tool_call_update')
    assert.ok(String(read.rawOutput).includes(expected))
    assert.match(String(read.rawOutput), /example\.ts.*old.*new/)
  }
  const received = service.db
    .history(back.row.id)
    .findLast((e) => e.sessionUpdate === 'tool_call' && e.toolCallId === '1')
  assert.ok(received?.sessionUpdate === 'tool_call')
  const prompt = JSON.stringify(received.rawInput)
  assert.match(prompt, /acp_history_read id=\d+ field=detail/)
  assert.match(prompt, /ACP · second/)
  assert.doesNotMatch(prompt, /BUILD_FAILED|ACP · first|read history/)
  await assert.rejects(call('list', {}), /HISTORY_ACCESS_DENIED/)
  await bridge.bind({ session })
  const search = () => call('search', { query: 'BUILD_FAILED' })
  const hits = await search()
  assert.equal(hits.detailsEnabled, true)
  await assert.rejects(call('read', { id: 1, field: 'detail' }), /NO_DETAIL/)
  assert.equal(hits.items.length, 2)
  assert.equal(hits.items[0].match.field, 'detail')
  const id = hits.items[0].id
  let offset = 0,
    full = ''
  do {
    const page = await call('read', { id, field: 'detail', offset })
    full += page.text
    offset = page.next
  } while (offset !== undefined)
  assert.ok(full.includes(expected))
  await assert.rejects(call('read', { id, session: 'other' }))
  prefs.details = false
  await assert.rejects(
    call('read', { id, field: 'detail' }),
    /DETAIL_SHARING_DISABLED/,
  )
  const hidden = await search()
  assert.equal(hidden.detailsEnabled, false)
  assert.match(hidden.detailHint, /sharing is off/)
  assert.equal(hidden.items.length, 0)
  prefs.details = true
  assert.equal((await search()).items.length, 2)
  prefs.cwd = join(prefs.cwd, 'other')
  assert.equal((await search()).items.length, 0)
  prefs.cwd = first.row.cwd
  messages.splice(0, 2)
  assert.equal((await search()).items.length, 1)
  owner.session.header.origin = 'subagent'
  await assert.rejects(search(), /HISTORY_ACCESS_DENIED/)
  owner.session.header.origin = 'root'
  prefs.sync = false
  await assert.rejects(search(), /HISTORY_SYNC_DISABLED/)
})

test('native → ACP without MCP discovery inlines authorized output only, skipping history recursion and hidden data', async (t) => {
  const { messages, service, run } = harness(t)
  const a = await service.call('add', {
    name: 'plain',
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), resolve('tests/agent.ts')],
  })
  const text = ' 详情📝'.repeat(10000)
  messages.push(
    { role: 'user', id: 'one', content: 'first' },
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          id: 'build',
          name: 'compile',
          arguments: 'secret',
        },
        { type: 'reasoning', text: 'private' },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'build',
      content: [{ type: 'text', text }],
      isError: true,
    },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'lookup', name: 'acp_history_read' }],
    },
    { role: 'tool', toolCallId: 'lookup', content: 'recursive' },
    { role: 'tool', toolCallId: 'missing', content: 'orphan' },
    { role: 'user', source: { kind: 'runtime-context' }, content: 'private' },
  )
  const { reply } = await run(a.id, 'continue')
  assert.ok(reply.includes(text))
  assert.match(reply, /compile[\s\S]*failed/)
  assert.doesNotMatch(reply, /secret|private|recursive|orphan|acp_history_read/)
})

test('turning off tool details hides terminal and file snapshots but retains tool, plan and compaction status', () => {
  const events: Event[] = [
    {
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'p', content: 'Review build' },
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 't',
      name: 'compile',
      title: 'Build',
      rawInput: { secret: 'private' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 't',
      status: 'failed',
      rawOutput: {
        stdout: 'compiler output',
        stderr: 'compiler error',
        token: 'private',
      },
    },
    {
      sessionUpdate: 'terminal',
      terminalId: 'shell',
      output: 'shell output',
      truncated: false,
      command: 'private',
    },
    {
      sessionUpdate: 'compaction_update',
      compactionId: 'c',
      status: 'completed',
      summary: [{ type: 'text', text: 'private' }],
    },
    {
      sessionUpdate: 'turn_changes',
      cwd: '/tmp',
      added: 1,
      deleted: 1,
      total: 1,
      files: [
        {
          path: 'src.ts',
          display: 'src.ts',
          oldText: 'before',
          newText: 'after',
          added: 1,
          deleted: 1,
        },
      ],
    },
    {
      sessionUpdate: 'agent_message_chunk',
      childId: 'child',
      content: { type: 'text', text: 'private' },
    },
  ]
  const project = (details = false) =>
    planHandoff({
      messages: [{ id: 'request', role: 'user', content: 'run' }],
      currentInputCount: 0,
      mark: null,
      enabled: true,
      details,
      activity: () => events.map((event) => ({ speaker: 'A', event })),
    })
  const publicView = project()
  assert.match(
    publicView.prefix!,
    /Review build[\s\S]*compile[\s\S]*failed[\s\S]*Compaction[\s\S]*src.ts/,
  )
  assert.doesNotMatch(
    JSON.stringify(publicView.timeline),
    /private|compiler |shell output|before|after/,
  )
  const shared = project(true)
  assert.match(
    shared.prefix!,
    /compiler output\ncompiler error[\s\S]*shell output[\s\S]*before.*after/,
  )
  assert.doesNotMatch(shared.prefix!, /private/)
  assert.equal(
    shared.render(shared.timeline.length)?.match(/acp_history_read/g)?.length,
    3,
  )
})

test('explicit new/load/resume boundary applies to future tool snapshots as well as the initial prompt', () => {
  const messages: HistoryMessage[] = [
    { role: 'user', id: 'old', content: 'private' },
    { role: 'user', id: 'fresh', content: 'start' },
  ]
  const first = planHandoff({
    messages,
    currentInputIds: ['fresh'],
    currentInputCount: 1,
    enabled: true,
    mark: { skipInitial: true, count: 0, tail: [] },
  })
  assert.deepEqual(first.timeline, [])
  const mark = { ...buildWatermark(first.all), startInput: first.startInput }
  messages.push({ role: 'assistant', content: 'next' })
  const next = () =>
    planHandoff({ messages, currentInputCount: 0, enabled: true, mark })
  assert.deepEqual(
    next().timeline.map((e) => e.text),
    ['start', 'next'],
  )
  assert.doesNotMatch(next().prefix!, /private|start/)
  messages.splice(1, 1)
  assert.deepEqual(next().timeline, [])
})

test('live sessions sharing a process have independent MCP grants; idle, revoked or rewritten snapshots cannot be read', async (t) => {
  const { service, cwd } = harness(t)
  const agent = await service.call('add', {
    name: 'fixture',
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), resolve('tests/agent.ts')],
  })
  const link = await service.link(agent.id, cwd).ready
  const [a, b] = await Promise.all([link.open(), link.open()])
  let allowed = true
  async function attach(sid: string) {
    const history = link.sessions.get(sid)!.history!
    const { command, args } = history.server
    const client = new Client({ name: 'grant-test', version: '1' })
    await client.connect(new StdioClientTransport({ command, args }))
    t.after(() => client.close())
    await client.listTools()
    const read = (field = 'text') =>
      client.callTool({ name: 'acp_history_read', arguments: { id: 1, field } })
    const start = (text = sid, detailsEnabled = true) =>
      history.begin({
        session: sid,
        detailsEnabled,
        timeline: [{ speaker: 'user', text }],
        authorized: () => allowed,
        render: () => undefined,
      })
    const inactive = await read()
    assert.equal(inactive.isError, true)
    assert.match(JSON.stringify(inactive), /HISTORY_INACTIVE/)
    assert.equal(start(), 1)
    assert.match(JSON.stringify(await read('detail')), /NO_DETAIL/)
    history.end()
    assert.equal(start(sid, false), 1)
    const list = await client.callTool({
      name: 'acp_history_list',
      arguments: {},
    })
    assert.match(JSON.stringify(list), /sharing is off/)
    assert.match(
      JSON.stringify(await read('detail')),
      /DETAIL_SHARING_DISABLED/,
    )
    history.end()
    assert.equal(start(), 1)
    return { read, start, history }
  }
  const left = await attach(a.sid),
    right = await attach(b.sid)
  assert.notEqual(a.sid, b.sid)
  assert.ok(JSON.stringify(await left.read()).includes(a.sid))
  assert.ok(JSON.stringify(await right.read()).includes(b.sid))
  left.history.end()
  assert.equal((await left.read()).isError, true)
  assert.ok(JSON.stringify(await right.read()).includes(b.sid))
  allowed = false
  assert.equal((await right.read()).isError, true)
  allowed = true
  assert.equal(left.start(), 1)
  left.history.end()
  assert.equal(left.start('rewritten'), undefined)
  assert.equal((await left.read()).isError, true)
  await link.end(a.sid)
  assert.throws(() => left.start())
  await link.open(a, 'load')
  const restored = await attach(a.sid)
  assert.notEqual(restored.history.server.args[1], left.history.server.args[1])
  service.revokeHistory()
  assert.equal((await restored.read()).isError, true)
  await link.end(a.sid)
  await link.open(a, 'resume')
  const resumed = await attach(a.sid)
  assert.notEqual(
    resumed.history.server.args[1],
    restored.history.server.args[1],
  )
  assert.equal(link.agent.mcpServers.length, 0)
})
