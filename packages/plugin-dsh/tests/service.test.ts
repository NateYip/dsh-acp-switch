import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Service } from '../src/core/service.js'
import { prepare, complete } from '../src/core/content.js'
import { Interactions } from '../src/core/interaction.js'
import { apply } from '../src/host/index.js'
import { NativeBridge } from '../src/host/bridge.js'
import { registerRpc } from '../src/host/rpc.js'
import { defaults } from '../src/shared/preferences.js'
import type { SignalHandler } from '../src/host/dsh.js'
import type { Input } from '../src/shared/events.js'
import type { Params } from '../src/shared/contracts.js'
import { fixture, fakeHost } from './fixture.js'

test('sign-in without status support sends only authenticate', async (t) => {
  const { s, a, cwd, call } = await fixture(t)
  const link = s.link(a.id, cwd)
  const requests = t.mock.method(link, 'request')
  await call('login', { methodId: 'login' })
  assert.equal(link.noticeKey, 'error.signedIn')
  assert.deepEqual(
    requests.mock.calls.map((c) => c.arguments[0]),
    ['authenticate'],
  )
  assert.equal(s.link(a.id, cwd, false), link)
  assert.equal(s.db.list().length, 1)
})

for (const [status, notice] of [
  ['authenticated', 'error.signedIn'],
  ['not_required', 'error.signedIn'],
  ['unknown', 'error.loginUnconfirmed'],
  ['failed', 'error.loginUnconfirmed'],
  ['unauthenticated', undefined],
  ['notification', undefined],
] as const) {
  test(`sign-in with auth/status: ${status}`, async (t) => {
    const { s, a, cwd, call } = await fixture(t, {
      env: { ACP_TEST_AUTH_STATUS: status },
    })
    const link = s.link(a.id, cwd)
    const login = call('login', { methodId: 'login' })
    if (notice) await login
    else {
      await assert.rejects(login, { code: 'acp/stillSignedOut' })
      assert.equal(link.auth?.state, 'unauthenticated')
    }
    assert.equal(link.noticeKey, notice)
  })
}

test('RPC distinguishes sign-in, creation and restoration errors without retrying', async (t) => {
  const { s, a, cwd, call } = await fixture(t)
  let handle!: SignalHandler
  const host = fakeHost({
    on() {},
    llm: { registerAdapter() {} },
    connection: { rpc: { handle: (_, h) => (handle = h) } },
  })
  t.after(
    registerRpc(host, new NativeBridge(host, s), async () => undefined, {
      get: () => defaults,
      async save() {},
    }),
  )
  const link = s.link(a.id, cwd)
  await call('login', { methodId: 'login' })
  let code = -32000
  const request = t.mock.method(link, 'request', async () => {
    throw Object.assign(Error('private agent details'), { code })
  })
  const failure = async (method: string, params: object, expected: string) => {
    const result = await handle(
      method,
      { agent: a.id, cwd, ...params },
      AbortSignal.timeout(2000),
      { principal: { kind: 'owner' } },
    )
    assert(!result.ok)
    assert.equal(result.error.code, `acp/${expected}`)
    assert.match(result.error.message, /断开连接/)
    assert.doesNotMatch(JSON.stringify(result), /private agent details/)
  }
  await failure('new', {}, 'newLoginRequired')
  assert.equal(link.noticeKey, undefined)
  for (const mode of ['load', 'resume'])
    await failure('open', { sid: 'remote', mode }, 'restoreLoginRequired')
  await failure('login', { methodId: 'login' }, 'loginRejected')
  code = -32800
  await failure('login', { methodId: 'login' }, 'loginTimeout')
  code = -32603
  await failure('login', { methodId: 'login' }, 'loginRequest')
  assert.deepEqual(
    request.mock.calls.map((c) => c.arguments[0]),
    [
      'session/new',
      'session/load',
      'session/resume',
      'authenticate',
      'authenticate',
      'authenticate',
    ],
  )
  assert.equal(s.link(a.id, cwd, false), link)
  request.mock.restore()
  await call('disconnect')
  await call('connect')
  assert.notEqual(s.link(a.id, cwd, false), link)
  await call('new')
})

test('stdio, authentication, tool diff, persisted drafts and restart recovery', async (t) => {
  const { s, call, id, cwd } = await fixture(t, {
    additionalDirectories: [tmpdir()],
  })
  assert.equal((await call('connect')).protocolVersion, 1)
  await call('login', { methodId: 'login' })
  await assert.rejects(call('login', { methodId: 'unknown' }))
  assert.equal(
    (await call('send', { id, input: { text: 'test' } })).answer,
    'Echo test',
  )
  const events = s.db.events(id)
  assert(events[2].sessionUpdate === 'tool_call_update')
  assert.equal(events[2].content?.[0].type, 'diff')
  const stop = events.at(-1)
  assert(stop?.sessionUpdate === 'stop')
  assert.equal(stop.stopReason, 'end_turn')
  const draftWithData = {
    text: 'test',
    refs: [{ token: 'x', name: 'x', kind: 'image' as const, data: 'omitted' }],
  }
  await call('draft', {
    id,
    data: draftWithData,
  })
  await s.dispose()
  const s2 = new Service(cwd)
  t.after(() => s2.dispose())
  assert(!('data' in s2.db.draft(id)!.refs[0]))
  await s2.call('open', { id })
  await s2.call('close', { id })
  await s2.call('open', { id, mode: 'load' })
  assert.equal(s2.db.events(id).length, events.length)
  assert.equal((await s2.prompt(id, { text: 'again' })).answer, 'Echo again')
  await s2.call('logout', { id })
})
test('minimal agent guards and isolation', async (t) => {
  const { s, call, cwd, id } = await fixture(t, {}, true)
  for (const method of ['logout', 'list', 'delete'] as const)
    await assert.rejects(call(method, { id }))
  const a2 = s.db.add({
    name: 'Fixture2',
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), resolve('tests/agent.ts')],
  })
  const row = await s.call('new', { agent: a2.id, cwd })
  const answers = await Promise.all([
    s.prompt(id, { text: 'A' }),
    s.prompt(row.id, { text: 'B' }),
  ])
  assert.deepEqual(
    answers.map((x) => x.answer),
    ['Echo A', 'Echo B'],
  )
  const first = s.db.events(id)[0]
  assert(first.sessionUpdate === 'user')
  assert.equal(first.text, 'A')
  await call('disconnect')
  await assert.rejects(call('open', { id }), /无法恢复/)
})
test('pagination, remote replay, metadata and idempotent delete', async (t) => {
  const { s, call } = await fixture(t)
  const first = await call('list')
  assert.equal(
    (await call('list', { cursor: first.nextCursor })).sessions[0].sessionId,
    'next',
  )
  const { id, sid } = await call('open', { sid: 'remote', mode: 'load' })
  const replay = s.db.events(id)[0]
  assert(
    replay.sessionUpdate === 'agent_message_chunk' &&
      replay.content.type === 'text',
  )
  assert.equal(replay.content.text, 'replay')
  s.db.append(id, { sessionUpdate: 'session_info_update', title: 'Updated' })
  s.db.append(id, {
    sessionUpdate: 'session_info_update',
    updatedAt: '2026-01-01T00:00:00Z',
  })
  assert.equal(s.db.get(id).title, 'Updated')
  await call('delete', { id })
  await call('delete', { sid })
  assert.throws(() => s.db.get(id))
})
test('permissions, validated forms, URL completion and cancellation', async (t) => {
  const { s, id, question, call } = await fixture(t)
  const answer = async (
    text: string,
    response: Omit<Params<'answer'>, 'request'>,
  ) => {
    const done = s.prompt(id, { text })
    const q = await question()
    await call('answer', { request: q.id, ...response })
    return JSON.parse((await done).answer)
  }
  assert.equal((await answer('ask', { optionId: 'ok' })).outcome.optionId, 'ok')
  const form = s.prompt(id, { text: 'form' })
  const q = await question()
  await assert.rejects(
    call('answer', { request: q.id, action: 'accept', content: {} }),
  )
  await call('answer', {
    request: q.id,
    action: 'accept',
    content: { name: 'ok' },
  })
  assert.equal(JSON.parse((await form).answer).content.name, 'ok')
  assert.equal((await answer('url', { action: 'accept' })).action, 'accept')
  assert(s.db.events(id).some((x) => x.sessionUpdate === 'notice'))
  const done = s.prompt(id, { text: 'ask' })
  await question()
  await call('cancel', { id })
  assert.equal(JSON.parse((await done).answer).outcome.outcome, 'cancelled')
  const pending = s.prompt(id, { text: 'wait' })
  await assert.rejects(s.prompt(id, { text: 'second' }), /忙碌/)
  await delay(50)
  await call('cancel', { id })
  assert.equal((await pending).stopReason, 'cancelled')
  assert.equal(s.busy.size, 0)
})
test('unsafe elicitations never reach UI', () => {
  const i = new Interactions()
  assert.throws(() =>
    i.ask('elicitation', {
      mode: 'url',
      sessionId: 'one',
      message: 'test',
      elicitationId: 'q',
      url: 'javascript:alert(1)',
    }),
  )
  assert.throws(() =>
    i.ask('elicitation', {
      sessionId: 'one',
      message: 'test',
      mode: 'form',
      requestedSchema: { properties: { api_key: { type: 'string' } } },
    }),
  )
  assert.equal(i.items().length, 0)
})
test('file completion, ranges, media guards, snapshots and attachment order', async () => {
  const path = mkdtempSync(join(tmpdir(), 'acp-content-'))
  writeFileSync(join(path, 'a.txt'), '1\n2\n3')
  const [file] = await complete(path, 'a')
  assert.deepEqual(Object.keys(file), ['name', 'path', 'directory'])
  const input: Input = {
    text: 'foo @a bar @b baz',
    refs: [
      {
        token: '@b',
        name: 'x',
        kind: 'image',
        mime: 'image/png',
        data: 'eA==',
      },
      { token: '@a', ...file, kind: 'text', start: 2, end: 2 },
    ],
  }
  await assert.rejects(prepare(path, input), /image/)
  const { prompt, event } = await prepare(path, input, { image: true })
  assert.deepEqual(
    prompt.map((x) => x.type),
    ['text', 'resource_link', 'text', 'image', 'text'],
  )
  const part = event.prompt_parts[1]
  assert(part.type === 'resource' && 'text' in part.resource)
  assert.equal(part.resource.text, '2')
  assert.equal(
    (await prepare(path, input, { image: true, embeddedContext: true }))
      .prompt[1].type,
    'resource',
  )
  writeFileSync(file.path, Buffer.alloc(262145))
  await assert.rejects(prepare(path, input, { image: true }), /过大/)
})
test('keyring priority and config exclusions using an isolated fake keyring', async (t) => {
  const { a, s, cwd } = await fixture(t, { env: { ACP_TEST: 'base' } })
  let secret: string | null = null
  s.db.entry = async () => ({
    setPassword: (v) => {
      secret = v
    },
    getPassword: () => secret,
    deleteCredential: () => {
      secret = null
    },
  })
  await s.db.setSecret(a, 'ACP_TEST', 'marker-1234')
  assert.equal((await s.db.environment(a)).ACP_TEST, 'marker-1234')
  assert(
    !readFileSync(join(cwd, 'agents.json'), 'utf8').includes('marker-1234'),
  )
  assert.throws(() =>
    s.db.add({ name: 'bad', command: 'tool', env: { API_KEY: 'bad' } }),
  )
  await s.db.setSecret(a, 'ACP_TEST', '')
  assert.equal((await s.db.environment(a)).ACP_TEST, 'base')
})
test('missing keyring leaves non-secret agents usable and fails closed for saved secrets', async (t) => {
  const { a, s, cwd } = await fixture(t, { env: { ACP_TEST: 'base' } })
  const config = () => readFileSync(join(cwd, 'agents.json'), 'utf8')
  const original = config()
  const unavailable = { code: 'acp/keychainUnavailable' }
  s.db.entry = async () => {
    throw Error('native binding missing')
  }
  assert.equal((await s.db.environment(a)).ACP_TEST, 'base')
  await assert.rejects(s.db.setSecret(a, 'ACP_TEST', 'marker'), unavailable)
  assert.equal(config(), original)
  a.secrets.push('ACP_TEST')
  await assert.rejects(s.db.environment(a), unavailable)
  await assert.rejects(s.db.setSecret(a, 'ACP_TEST', ''), unavailable)
  assert.deepEqual(a.secrets, ['ACP_TEST'])
  assert.equal(config(), original)

  let handle!: SignalHandler
  const host = fakeHost({
    on() {},
    llm: { registerAdapter() {} },
    connection: { rpc: { handle: (_, h) => (handle = h) } },
  })
  const bridge = new NativeBridge(host, s)
  t.after(registerRpc(host, bridge, async () => undefined, {
    get: () => defaults,
    async save() {},
  }))
  const result = await handle(
    'secret',
    { agent: a.id, name: 'ACP_TEST', value: 'marker' },
    AbortSignal.timeout(1000),
    { principal: { kind: 'owner' } },
  )
  assert(!result.ok)
  assert.equal(result.error.code, unavailable.code)
  assert.doesNotMatch(JSON.stringify(result), /marker|native binding missing/)
})
test('untrusted DSH peer denied before reading state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-host-'))
  process.env.DSH_HOME = dir
  process.env.EKO_GATEWAY_ENABLED = 'false'
  let handle!: SignalHandler, dispose!: () => Promise<void>
  apply(
    fakeHost({
      tools: { register() {} },
      llm: { registerAdapter() {} },
      webServer: { register: () => () => {} },
      on() {},
      connection: { rpc: { handle: (_, h) => (handle = h) } },
      effect: (f) => (dispose = f()),
    }),
  )
  const res = await handle('state', { cwd: dir }, AbortSignal.timeout(200), {
    principal: { kind: 'guest' },
  })
  assert(!res.ok)
  assert.equal(res.error.code, 'acp/forbidden')
  await dispose()
})
