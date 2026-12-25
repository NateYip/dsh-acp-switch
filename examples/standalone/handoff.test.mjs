import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import { Conversation } from '@acp-switch/core'
import { prompt, reconcileReplay } from '@acp-switch/core/acp'
import { openHistoryBridge } from '@acp-switch/core/bridge'
import { SqliteJournal } from '@acp-switch/core/sqlite'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable, Writable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

async function launch(t, onUpdate, script = './agent.mjs', args = []) {
  const child = spawn(process.execPath, [
    fileURLToPath(new URL(script, import.meta.url)),
    ...args,
  ])
  t.after(() => child.kill())
  const conn = client({ name: 'standalone' })
    .onNotification('session/update', ({ params }) => onUpdate(params))
    .connect(
      ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
    )
  await conn.agent.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
  })
  return conn
}

async function connect(t, conversation, instance, { bridge, onRead } = {}) {
  let observe
  let received
  const conn = await launch(t, (params) => {
    observe?.(params)
    // The fixture reports exactly what crossed the wire, not the prepared plan.
    if (
      params.update.sessionUpdate === 'tool_call' &&
      params.update.toolCallId === '1'
    )
      received = params.update.rawInput
    if (
      params.update.sessionUpdate === 'tool_call_update' &&
      params.update.toolCallId === '2'
    )
      onRead?.(params.update.rawOutput)
  })
  const { sessionId } = await conn.agent.request('session/new', {
    cwd: process.cwd(),
    mcpServers: bridge ? [bridge.server] : [],
  })
  const target = { instance, sessionId }
  bridge?.bind(target)
  return async (text) => {
    received = undefined
    await prompt(conversation, {
      target,
      text,
      history: bridge,
      shareToolDetails(update) {
        if (update.status !== 'failed' || typeof update.rawOutput !== 'string')
          return
        return JSON.stringify({
          log: update.rawOutput,
          diff: update.content?.find((part) => part.type === 'diff'),
        })
      },
      async send(request, record) {
        observe = record
        try {
          return await conn.agent.request('session/prompt', request)
        } finally {
          observe = undefined
        }
      },
    })
    assert.equal(received.at(-1).text, text)
    return received
      .slice(0, -1)
      .map((b) => b.text)
      .join('')
  }
}

test(
  'standalone ACP A → B → C → A over stdio',
  { timeout: 15000 },
  async (t) => {
    const conversation = new Conversation()
    const [a, b, c] = await Promise.all(
      ['A', 'B', 'C'].map((id) => connect(t, conversation, id)),
    )
    assert.equal(await a('first'), '')
    assert.equal(await a('second'), '')
    const toB = await b('third')
    assert.match(toB, /reply: first[\s\S]*reply: second/)
    assert.match(toB, /"status":"completed"/)
    assert.doesNotMatch(toB, /third/)
    assert.match(await c('fourth'), /reply: first[\s\S]*reply: third/)
    const back = await a('fifth')
    assert.match(back, /reply: third[\s\S]*reply: fourth/)
    assert.doesNotMatch(back, /first|second|fifth/)
    assert.equal(back.match(/\[Context Handoff\]/g).length, 1)
  },
)

function room(t) {
  const dir = mkdtempSync(join(tmpdir(), 'acp-history-'))
  const path = join(dir, 'shared.db')
  const db = new DatabaseSync(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(
    'CREATE TABLE example_grant(enabled INTEGER); INSERT INTO example_grant VALUES(1)',
  )
  const source = new SqliteJournal(db, 'room')
  const conversation = new Conversation(source)
  const server = {
    name: 'history',
    command: process.execPath,
    env: [],
    args: [
      fileURLToPath(new URL('./history-server.mjs', import.meta.url)),
      path,
    ],
  }
  return { db, source, conversation, server }
}

test(
  'restart after lost response: recover only the last turn, without its handoff prefix',
  { timeout: 15000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-replay-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const dbPath = join(dir, 'host.db')
    const args = [join(dir, 'agent.db')]
    const open = (db) => new Conversation(new SqliteJournal(db, 'room'))
    const db = new DatabaseSync(dbPath)
    const conversation = open(db)
    let observe
    const first = await launch(
      t,
      (params) => observe(params),
      './replay-agent.mjs',
      args,
    )
    const options = { cwd: process.cwd(), mcpServers: [] }
    const { sessionId } = await first.agent.request('session/new', options)
    const target = { instance: 'A', sessionId, generation: 'original' }
    const send = (disconnect) =>
      prompt(conversation, {
        target,
        text: 'same 📝',
        send(request, record, deliveryId) {
          observe = record
          return first.agent.request('session/prompt', {
            ...request,
            _meta: { deliveryId, disconnect },
          })
        },
      })
    await send(false)
    await conversation.run('B', async () => ({
      delivered: [{ speaker: 'B', text: 'interleaved' }],
    }))
    await assert.rejects(send(true))
    assert.ok(conversation.outstanding())
    db.close()

    const reopened = new DatabaseSync(dbPath)
    t.after(() => reopened.close())
    const restored = open(reopened)
    const updates = []
    const next = await launch(
      t,
      (params) => updates.push(params),
      './replay-agent.mjs',
      args,
    )
    const { _meta } = await next.agent.request('session/load', {
      sessionId,
      ...options,
    })
    const replay = { target, updates, receipt: _meta.receipt }
    assert.equal(reconcileReplay(restored, replay), 'recovered')
    assert.equal(reconcileReplay(restored, replay), 'no-pending')
    assert.deepEqual(
      restored.read().entries.map((e) => e.text),
      ['same 📝', 'first answer', 'interleaved', 'same 📝', 'second answer'],
    )
    await restored.run('B', async (prefix) => {
      assert.match(prefix, /second answer/)
      assert.doesNotMatch(prefix, /interleaved|first answer/)
      return { delivered: [] }
    })
    await prompt(restored, {
      target,
      text: 'next',
      async send(request) {
        assert.deepEqual(request.prompt, [{ type: 'text', text: 'next' }])
        return { stopReason: 'end_turn' }
      },
    })
  },
)

test(
  'B reads A’s failed build and original diff over MCP; C without MCP gets the full detail',
  { timeout: 15000 },
  async (t) => {
    const { conversation, source } = room(t)
    const a = await connect(t, conversation, 'A')
    await a('run build')
    let allowed = true
    const bridge = await openHistoryBridge(source, () => allowed)
    t.after(() => bridge.close())
    assert.doesNotMatch(JSON.stringify(bridge.server), /shared\.db/)
    let recovered
    const b = await connect(t, conversation, 'B', {
      bridge,
      onRead: (detail) => {
        recovered = detail
      },
    })
    const prefix = await b('inspect failure')
    assert.match(
      prefix,
      /"status":"failed"[\s\S]*acp_history_read id=3 field=detail/,
    )
    assert.doesNotMatch(prefix, /BUILD_FAILED|example\.ts/)
    assert.deepEqual(JSON.parse(recovered), {
      log: '日志📝'.repeat(8000) + 'BUILD_FAILED' + 'end'.repeat(10000),
      diff: {
        type: 'diff',
        path: '/example.ts',
        oldText: 'old\n',
        newText: 'new\n',
      },
    })
    const c = await connect(t, conversation, 'C')
    const inline = await c('continue')
    assert.ok(inline.includes(recovered))
    assert.equal(inline.match(/BUILD_FAILED/g).length, 1)
    assert.doesNotMatch(inline, /read history|acp_history_read/)
    const previous = recovered
    recovered = undefined
    await a('run build')
    const second = await b('inspect again')
    assert.match(second, /acp_history_read id=15 field=detail/)
    assert.doesNotMatch(second, /BUILD_FAILED|example\.ts/)
    assert.equal(recovered, previous)
    allowed = false
    await assert.rejects(b('cannot fall back'), /access denied/)
    assert.equal(conversation.outstanding(), undefined)
  },
)

test(
  'local bridge binds once, checks discovery and pins pages across turns',
  { timeout: 15000 },
  async (t) => {
    const { source, conversation } = room(t)
    const target = { instance: 'B', sessionId: 'local' }
    const append = (text) =>
      conversation.run('A', async () => ({
        delivered: [
          { speaker: 'User', text },
          { speaker: 'Tool', text: 'output', detail: 'authorized' },
        ],
      }))
    await append('first')
    let allowed = true
    const bridge = await openHistoryBridge(source, () => allowed)
    t.after(() => bridge.close())
    const client = new Client({ name: 'probe', version: '1.0.0' })
    const call = (name, args) =>
      client.callTool({ name: `acp_history_${name}`, arguments: args })
    const list = async (args) =>
      JSON.parse((await call('list', args)).content[0].text)
    await client.connect(new StdioClientTransport(bridge.server))
    try {
      assert.equal((await call('read', { id: 1 })).isError, true)
      bridge.bind(target)
      assert.throws(() => bridge.bind(target), /already bound/)
      assert.throws(
        () => bridge.revisionFor({ ...target, generation: 'new' }, source),
        /denied/,
      )
      assert.throws(() => bridge.revisionFor(target, {}), /denied/)
      assert.equal(bridge.revisionFor(target, source), undefined)
      await client.listTools()
      assert.equal(bridge.revisionFor(target, source), 2)
      const first = await list({ limit: 1 })
      await append('second')
      assert.equal((await call('read', { id: 3 })).isError, true)
      assert.equal((await call('list', { revision: 4 })).isError, true)
      assert.equal(bridge.revisionFor(target, source), 4)
      const page = await list({ after: first.next, revision: first.revision })
      assert.deepEqual(
        page.items.map((item) => item.id),
        [2],
      )
      assert.equal((await list({})).items.length, 4)
      allowed = false
      assert.equal((await call('read', { id: 1 })).isError, true)
      allowed = true
      assert.throws(() => bridge.revisionFor(target, source), /denied/)
    } finally {
      await client.close()
    }
  },
)

test('a local agent ignoring MCP gets authorized inline data; closing disallows reuse', async (t) => {
  const { source, conversation } = room(t)
  const target = { instance: 'B', sessionId: 'local' }
  await conversation.run('A', async () => ({
    delivered: [{ speaker: 'Tool', text: 'failed', detail: 'original detail' }],
  }))
  const history = await openHistoryBridge(source, () => true)
  t.after(() => history.close())
  history.bind(target)
  const turn = () =>
    prompt(conversation, {
      target,
      text: 'next',
      history,
      async send(request) {
        assert.match(request.prompt[0].text, /original detail/)
        assert.doesNotMatch(request.prompt[0].text, /acp_history_read/)
        return { stopReason: 'end_turn' }
      },
    })
  await turn()
  await history.close()
  await assert.rejects(turn(), /denied/)
  assert.equal(conversation.outstanding(), undefined)
})

test(
  'stdio tools reject scope selection, invalid references and revoked access',
  { timeout: 15000 },
  async (t) => {
    const { conversation, db, server } = room(t)
    await conversation.run('A', async () => ({
      delivered: [{ speaker: 'A', text: 'visible' }],
    }))
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(
      new StdioClientTransport({ command: server.command, args: server.args }),
    )
    try {
      const call = (name, args) =>
        client.callTool({ name: `acp_history_${name}`, arguments: args })
      const { tools } = await client.listTools()
      assert.equal(tools.length, 3)
      assert.ok(tools.every((tool) => tool.annotations.readOnlyHint))
      assert.match((await call('read', { id: 1 })).content[0].text, /visible/)
      assert.equal(
        (await call('read', { id: 1, scope: 'other' })).isError,
        true,
      )
      assert.equal((await call('read', { id: 2 })).isError, true)
      db.exec('UPDATE example_grant SET enabled=0')
      for (const [name, args] of [
        ['list', {}],
        ['search', { query: 'visible' }],
        ['read', { id: 1 }],
      ]) {
        const denied = await call(name, args)
        assert.equal(denied.isError, true)
        assert.doesNotMatch(denied.content[0].text, /visible|shared\.db/)
      }
    } finally {
      await client.close()
    }
  },
)
