import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import { TerminalLogin } from '../src/infrastructure/acp/terminal-login.js'
import { fakeHost, fixture } from './fixture.js'

const minute = 60_000

async function setup(t: TestContext, minimal = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t, {}, minimal)
  const link = f.s.link(f.a.id, f.cwd, false)!
  const tick = (ms: number) => t.mock.timers.tick(ms)
  return { ...f, link, tick }
}

test('15 minute default: menu reads do not renew; the next turn resumes the bound chat', async (t) => {
  const { s, row, id, call, link, tick } = await setup(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const session = 'local'
  s.db.bind(session, row, null)
  await s.prompt(id, { text: 'before' })
  const history = s.db.events(id)
  const exited = once(link.proc!, 'exit')
  tick(15 * minute - 1)
  assert.ok((await bridge.call('menu', { session })).active)
  assert.ok((await call('state', { id })).session)
  s.setIdleReleaseMinutes(15)
  tick(1)
  assert.equal(s.links.size, 0)
  await exited
  const menu = await bridge.call('menu', { session })
  assert.equal(menu.active, false)
  assert.equal(menu.selected?.id, id)
  assert.deepEqual(s.db.events(id), history)
  assert.equal((await s.prompt(id, { text: 'after' })).answer, 'Echo after')
  assert.equal(s.link(row.agent, row.cwd, false)?.active.get(row.sid), id)
  assert.equal(s.db.list().length, 1)
})

test('disabled and reconfigured deadlines apply independently per agent + cwd, including startup', async (t) => {
  const { s, cwd, a, link, tick } = await setup(t)
  s.setIdleReleaseMinutes(0)
  const dir = join(cwd, 'other')
  mkdirSync(dir)
  const other = await s.link(a.id, dir).ready
  tick(60 * minute)
  assert.equal(s.links.size, 2)
  s.setIdleReleaseMinutes(1)
  tick(minute - 1)
  await other.request('session/list', { cwd: dir })
  tick(1)
  assert.ok(link.closed)
  assert.ok(!other.closed)
  const starting = s.link(a.id, cwd)
  tick(2 * minute)
  assert.ok(other.closed)
  assert.ok(!starting.closed)
  await starting.ready
  tick(minute - 1)
  assert.ok(!starting.closed)
  tick(1)
  assert.equal(s.links.size, 0)
})

test('no resume or load: even one live chat pins its link until explicitly closed', async (t) => {
  const { s, link, tick, id, call } = await setup(t, true)
  const second = await call('new')
  s.setIdleReleaseMinutes(1)
  tick(2 * minute)
  await call('close', { id: second.id })
  tick(2 * minute)
  assert.ok(!link.closed)
  assert.equal(
    (await s.prompt(id, { text: 'still here' })).answer,
    'Echo still here',
  )
  await call('close', { id })
  tick(minute)
  assert.ok(link.closed)
})

test('load-only links can be released; missing restore support on restart never forks a new chat', async (t) => {
  const { s, row, link, tick } = await setup(t)
  s.setIdleReleaseMinutes(1)
  link.sc.resume = undefined
  tick(minute)
  assert.ok(link.closed)

  const next = await s.link(row.agent, row.cwd).ready
  next.sc.resume = undefined
  next.caps.loadSession = false
  await assert.rejects(s.prompt(row.id, { text: 'cannot restore' }))
  assert.equal(next.active.size, 0)
  assert.deepEqual(s.db.events(row.id), [])

  next.caps.loadSession = true
  await s.prompt(row.id, { text: 'load' })
  assert.equal(next.active.get(row.sid), row.id)
  assert.equal(s.db.list().length, 1)
  const first = s.db.events(row.id)[0]
  assert.equal(first.sessionUpdate, 'agent_message_chunk')
  assert.deepEqual(first.content, { type: 'text', text: 'replay' })
})

test('overlapping requests, failures and turn preparation defer the entire idle window', async (t) => {
  const { s, id, row, link, tick } = await setup(t)
  s.setIdleReleaseMinutes(1)
  const sessionId = row.sid
  const pending = link.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'wait' }],
  })
  await assert.rejects(
    link.request('session/set_config_option', {
      sessionId,
      configId: 'unknown',
      value: 'invalid',
    }),
  )
  tick(2 * minute)
  assert.ok(!link.closed)
  await link.conn.agent.notify('session/cancel', { sessionId })
  await pending
  tick(minute - 1)
  const turn = s.prompt(id, { text: 'work' }, false, 0)
  tick(2 * minute)
  assert.ok(!link.closed)
  await turn
  tick(minute - 1)
  assert.ok(!link.closed)
  tick(1)
  assert.ok(link.closed)
})

test('permissions, external confirmations and terminal sign-in pin an otherwise idle link', async (t) => {
  const { s, row, link, tick, call } = await setup(t)
  s.setIdleReleaseMinutes(1)
  const pending = link.questions.ask('permission', {
    sessionId: row.sid,
    toolCall: { toolCallId: 'permission' },
    options: [],
  })
  tick(2 * minute)
  assert.ok(!link.closed)
  link.questions.cancel(row.sid)
  await pending
  const external = link.questions.ask('elicitation', {
    mode: 'url',
    sessionId: row.sid,
    message: 'sign in',
    elicitationId: 'login',
    url: 'https://example.org/',
  })
  await call('answer', {
    request: link.questions.items()[0].id,
    action: 'accept',
  })
  await external
  tick(2 * minute)
  assert.ok(!link.closed)
  await call('close', { id: row.id })
  const login = new TerminalLogin(
    'owner',
    () => {},
    () => {},
  )
  link.login = login
  tick(2 * minute)
  assert.ok(!link.closed)
  await call('loginIO', {
    agent: row.agent,
    cwd: row.cwd,
    session: 'owner',
    loginId: login.id,
    cancel: true,
  })
  tick(minute)
  assert.ok(link.closed)
})

test('optional URL completion only pins the connection after consent for a bounded time', async (t) => {
  const { s, row, link, tick } = await setup(t)
  s.setIdleReleaseMinutes(1)
  const pending = link.questions.ask('elicitation', {
    mode: 'url',
    sessionId: row.sid,
    message: 'Sign in',
    elicitationId: 'external',
    url: 'https://example.org/',
  })
  tick(30 * minute)
  assert.ok(!link.closed)
  link.questions.answer(link.questions.items()[0].id, { action: 'accept' })
  assert.deepEqual(await pending, { action: 'accept' })
  tick(15 * minute)
  assert.equal(link.questions.hasUrls, false)
  assert.equal(link.questions.finishUrl('external'), undefined)
  assert.ok(!link.closed)
  tick(minute)
  assert.ok(link.closed)
})

test('active local terminals and remote tools are protected outside a prompt', async (t) => {
  const { s, row, link, tick } = await setup(t)
  s.setIdleReleaseMinutes(1)
  const { terminalId } = link.tools.start({
    sessionId: row.sid,
    command: process.execPath,
    args: ['-e', 'process.exit(0)'],
  })
  tick(2 * minute)
  assert.ok(!link.closed)
  await link.tools.terminals.get(terminalId)!.done
  link.update(row.sid, {
    sessionUpdate: 'tool_call',
    title: 'work',
    toolCallId: 'task',
    status: 'in_progress',
  })
  link.update(row.sid, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'task',
  })
  tick(2 * minute)
  assert.ok(!link.closed)
  link.update(row.sid, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'task',
    status: 'completed',
  })
  tick(minute)
  assert.ok(link.closed)
})

test('live child work blocks release, historical running states from load do not', async (t) => {
  const { s, row, link, tick, call } = await setup(t)
  s.setIdleReleaseMinutes(1)
  await call('open', { sid: 'replayed-parent', mode: 'load' })
  const child = {
    sessionUpdate: 'subagent_update',
    sessionId: 'worker',
  } as const
  for (const state of ['running', 'requires_action'] as const) {
    link.update(row.sid, { ...child, state: { state } })
    tick(2 * minute)
    assert.ok(!link.closed)
  }
  link.update(row.sid, {
    ...child,
    state: { state: 'idle', stopReason: 'end_turn' },
  })
  tick(minute - 1)
  assert.ok(!link.closed)
  tick(1)
  assert.ok(link.closed)
})
