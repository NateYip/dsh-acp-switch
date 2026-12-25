import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { NativeBridge } from '../src/host/bridge.js'
import type { Agent, Host } from '../src/host/dsh.js'
import { streamStep } from '../src/host/stream-adapter.js'
import { fakeHost, fixture } from './fixture.js'

function mockAgent(id: string): Agent {
  let current: { provider: string; model: string } | undefined = {
    provider: 'deepseek',
    model: 'deepseek-chat',
  }
  return {
    id,
    session: { sessionId: id },
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => current,
      select: (selection) => {
        current = selection
      },
    },
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待条件超时')
    await delay(10)
  }
}

test('syncs root session_info_update and plugin rename to DSH, ignoring child, blank, fallback and unbound updates', async (t) => {
  const { s, a, cwd, row, id } = await fixture(t)
  const renamed: { sessionId: string; title: string }[] = []
  const agent = mockAgent('dsh-1')
  const agents = new Map([[agent.id, agent]])
  const host = fakeHost({
    llm: { registerAdapter() {} },
    on() {},
    agents,
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
    workingDirectory: {
      host: () => null,
      get: () => cwd,
    },
    sessionController: {
      resolveAgent: async (sid) => ({ agent: agents.get(sid) }),
      prompt: async () => ({}),
      async rename(req) {
        renamed.push(req)
        return { title: req.title, seq: renamed.length }
      },
    },
  })
  const bridge = new NativeBridge(host, s)
  s.db.bind(agent.id, row, null)

  // 1. Live root session_info_update syncs to DSH; blank/null/undefined are ignored.
  const link = s.link(a.id, cwd)
  link.update(row.sid, {
    sessionUpdate: 'session_info_update',
    title: '  实时同步标题  ',
  })
  await waitFor(() => renamed.length === 1)
  assert.deepEqual(renamed[0], { sessionId: 'dsh-1', title: '实时同步标题' })

  link.update(row.sid, {
    sessionUpdate: 'session_info_update',
    title: '实时同步标题',
  })
  link.update(row.sid, {
    sessionUpdate: 'session_info_update',
    title: null,
  })
  link.update(row.sid, {
    sessionUpdate: 'session_info_update',
    title: '   ',
  })
  link.update(row.sid, {
    sessionUpdate: 'session_info_update',
  })
  await delay(40)
  assert.equal(renamed.length, 1)

  // 2. Child subagent session_info_update does not touch DSH session title.
  link.update(row.sid, {
    sessionUpdate: 'subagent_update',
    sessionId: 'child-1',
    title: '子任务',
    state: { state: 'running' },
  })
  link.update('child-1', {
    sessionUpdate: 'session_info_update',
    title: '子会话标题',
  })
  await delay(40)
  assert.equal(renamed.length, 1)

  // 3. Explicit plugin rename syncs normalized agent title even if repeated,
  //    while renaming an unbound remote session does not touch DSH.
  const normalized = await bridge.call('rename', {
    session: agent.id,
    agent: a.id,
    cwd,
    id,
    title: '  实时同步标题  ',
  })
  assert.equal(normalized, '实时同步标题')
  await waitFor(() => renamed.length === 2)
  assert.deepEqual(renamed[1], { sessionId: 'dsh-1', title: '实时同步标题' })

  await bridge.call('rename', {
    session: agent.id,
    agent: a.id,
    cwd,
    sid: 'remote',
    title: '仅远端会话',
  })
  await delay(40)
  assert.equal(renamed.length, 2)

  // 4. First-turn fallback title truncation does not rename DSH session.
  const other = await s.call('new', { agent: a.id, cwd })
  s.db.bind(agent.id, other, null)
  for await (const _ of streamStep(bridge, agent.id, {
    row: { ...other, session: agent.id, previous: null },
    turn: 1,
    signal: new AbortController().signal,
    input: [
      {
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'hello fallback title' }],
      },
    ],
  })) {
    // drain
  }
  assert.equal(s.db.get(other.id).title, 'hello fallback title')
  await delay(40)
  assert.equal(renamed.length, 2)

  // 5. After unbinding back to DSH native, further ACP updates do not touch DSH.
  await bridge.call('bind', { session: agent.id, agent: '' })
  link.update(other.sid, {
    sessionUpdate: 'session_info_update',
    title: '解绑后的标题',
  })
  await delay(40)
  assert.equal(renamed.length, 2)
})

test('bind syncs replayed session_info_update titles and explicit historical session titles to DSH', async (t) => {
  const { s, a, cwd } = await fixture(t)
  const renamed: { sessionId: string; title: string }[] = []
  const agent = mockAgent('dsh-bind')
  const agents = new Map([[agent.id, agent]])
  const bridge = new NativeBridge(
    fakeHost({
      llm: { registerAdapter() {} },
      on() {},
      agents,
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
      },
      workingDirectory: {
        host: () => null,
        get: () => cwd,
      },
      sessionController: {
        resolveAgent: async (sid) => ({ agent: agents.get(sid) }),
        prompt: async () => ({}),
        async rename(req) {
          renamed.push(req)
          return { title: req.title, seq: renamed.length }
        },
      },
    }),
    s,
  )

  // Load a remote session whose replay emits multiple session_info_update titles.
  const loaded = await bridge.call('bind', {
    session: agent.id,
    agent: a.id,
    sid: 'titled-remote',
    mode: 'load',
  })
  assert.equal(loaded?.title, '远端加载标题')
  await waitFor(() => renamed.length === 1)
  assert.deepEqual(renamed, [
    { sessionId: 'dsh-bind', title: '远端加载标题' },
  ])

  // Switch back to DSH native, then explicitly open the saved local chat by id.
  await bridge.call('bind', { session: agent.id, agent: '' })
  await bridge.call('bind', {
    session: agent.id,
    agent: a.id,
    chat: loaded!.id,
  })
  await waitFor(() => renamed.length === 2)
  assert.deepEqual(renamed[1], {
    sessionId: 'dsh-bind',
    title: '远端加载标题',
  })
})

test('title sync serializes rapid updates, preserves `this` binding, and tolerates DSH rename errors', async (t) => {
  const { s, a, cwd, row } = await fixture(t)
  const calls: string[] = []
  const gate = Promise.withResolvers<void>()
  let failNext = false
  const agent = mockAgent('dsh-serial')
  const agents = new Map([[agent.id, agent]])

  class FakeController {
    readonly tag = 'ok'
    async resolveAgent(sid: string) {
      return { agent: agents.get(sid) }
    }
    async prompt() {
      return {}
    }
    async rename(req: { sessionId: string; title: string }) {
      assert.equal(this.tag, 'ok')
      calls.push(req.title)
      if (calls.length === 1) await gate.promise
      if (failNext) {
        failNext = false
        throw new Error('session-title unavailable')
      }
      return { title: req.title, seq: calls.length }
    }
  }

  const host: Host = fakeHost({
    llm: { registerAdapter() {} },
    on() {},
    agents,
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
    workingDirectory: {
      host: () => null,
      get: () => cwd,
    },
    sessionController: new FakeController(),
  })
  new NativeBridge(host, s)
  s.db.bind(agent.id, row, null)

  const link = s.link(a.id, cwd)
  link.update(row.sid, { sessionUpdate: 'session_info_update', title: '标题1' })
  await waitFor(() => calls.length === 1)
  // Rapid updates while first rename is in flight should coalesce to the latest title.
  link.update(row.sid, { sessionUpdate: 'session_info_update', title: '标题2' })
  link.update(row.sid, { sessionUpdate: 'session_info_update', title: '标题3' })
  gate.resolve()

  await waitFor(() => calls.length === 2)
  assert.deepEqual(calls, ['标题1', '标题3'])

  // A DSH rename rejection must not break local persistence or future syncs.
  failNext = true
  link.update(row.sid, { sessionUpdate: 'session_info_update', title: '失败一次' })
  await waitFor(() => calls.length === 3)
  assert.equal(s.db.get(row.id).title, '失败一次')

  link.update(row.sid, { sessionUpdate: 'session_info_update', title: '恢复同步' })
  await waitFor(() => calls.length === 4)
  assert.deepEqual(calls, ['标题1', '标题3', '失败一次', '恢复同步'])
})
