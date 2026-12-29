import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { ZodError } from 'zod'
import { NativeBridge } from '../src/host/bridge.js'
import { parseCall } from '../src/shared/contracts.js'
import { initialValues, modeControl } from '../src/shared/model-options.js'
import { fakeHost, fixture } from './fixture.js'

test('the composer promotes one mode and preserves the agent’s order and wire IDs', () => {
  const modes = {
    currentModeId: 'ask',
    availableModes: [
      { id: 'ask', name: 'Ask' },
      { id: 'code', name: 'Code' },
    ],
  }
  const mode = {
    type: 'select' as const,
    category: 'mode',
    id: 'workflow',
    name: 'Workflow',
    currentValue: 'manual',
    options: [
      {
        group: 'common',
        name: 'Common',
        options: [
          { value: 'auto', name: 'Build' },
          { value: 'manual', name: 'Plan' },
        ],
      },
    ],
  }
  const inferred = { ...mode, category: undefined, id: 'mode' }
  const control = modeControl({
    modes,
    configOptions: [inferred, mode, { ...mode, id: 'other' }],
  })
  assert.equal(control?.option, mode)
  assert.equal(control?.value, 'manual')
  assert.deepEqual(control?.items, [
    { id: 'auto', label: 'Build' },
    { id: 'manual', label: 'Plan' },
  ])
  assert.deepEqual(control?.change('auto'), {
    configId: 'workflow',
    value: 'auto',
  })
  assert.equal(modeControl({ configOptions: [inferred] })?.option, inferred)
  assert.equal(
    modeControl({ modes, configOptions: [{ ...inferred, category: 'speed' }] }),
    undefined,
  )
  assert.equal(
    modeControl({ modes, configOptions: [{ ...mode, options: [] }] }),
    undefined,
  )
  assert.equal(
    modeControl({
      modes: { ...modes, availableModes: modes.availableModes.slice(0, 1) },
    }),
    undefined,
  )
  assert.deepEqual(modeControl({ modes, configOptions: [] })?.change('code'), {
    modeId: 'code',
  })
  const toggle = modeControl({
    configOptions: [
      {
        type: 'boolean',
        category: 'mode',
        id: 'plan',
        name: 'Plan',
        currentValue: true,
      },
    ],
  })
  assert.deepEqual(toggle?.change('false'), { configId: 'plan', value: false })
})

test('the settings menu expands recent chats only for the requested agent and workspace', async (t) => {
  const { s, a, cwd, row } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const params = { session: 'host', agent: a.id, cwd, manage: true }
  const ids = [row.id]
  for (let i = 0; i < 7; i++)
    ids.unshift(s.db.create(a.id, cwd, `recent-${i}`).id)
  s.db.create('other', cwd, 'another-agent')
  s.db.create(a.id, tmpdir(), 'another-workspace')
  const first = await bridge.call('menu', params)
  assert.deepEqual(
    first.chats?.map((c) => c.id),
    ids.slice(0, 5),
  )
  assert.equal(first.hasMoreChats, true)
  const all = await bridge.call('menu', { ...params, chatLimit: 10 })
  assert.deepEqual(
    all.chats?.map((c) => c.id),
    ids,
  )
  assert.equal(all.hasMoreChats, false)
  const exact = await bridge.call('menu', { ...params, chatLimit: ids.length })
  assert.equal(exact.hasMoreChats, false)
  assert.throws(() => parseCall('menu', { ...params, chatLimit: -1 }), ZodError)
})

// Inspect the actual NDJSON, including omitted fields and the boolean tag.
const peer = `
const send = msg => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }))
const log = []
let n = 0
const modes = { currentModeId: 'ask', availableModes: [
  { id: 'ask', name: 'Ask' }, { id: 'code', name: 'Code' }
] }
function snapshot(entries = []) {
  return { modes, configOptions: [
    { type: 'select', id: 'model', name: 'Model', category: 'model',
      currentValue: entries.find(e => e.configId === 'model')?.value ?? 'a',
      options: [{ name: 'A', value: 'a' }, { name: 'B', value: 'b' }] },
    // Deliberately ignore a requested change, as a real agent can.
    { type: 'boolean', id: 'fast', name: 'Fast', currentValue: true }
  ] }
}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id, params } = JSON.parse(line)
  if (method !== 'session/prompt') log.push({ method, params })
  switch (method) {
    case 'initialize':
      return send({ id, result: { protocolVersion: 1, agentCapabilities: {
        loadSession: true, sessionCapabilities: { resume: {}, options: {},
          additionalDirectories: {}, systemPrompt: {} }
      } } })
    case 'session/options':
      return send({ id, result: snapshot() })
    case 'session/new':
      return send({ id, result: { sessionId: 'new-' + ++n, ...snapshot(params.configOptions) } })
    case 'session/load':
    case 'session/resume':
      return send({ id, result: snapshot(params.configOptions) })
    case 'session/set_mode':
      return send({ id, result: {} })
    case 'session/prompt':
      send({ method: 'session/update', params: { sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(log) } }
      } })
      return send({ id, result: { stopReason: 'end_turn' } })
    default:
      send({ id, error: { code: -32601, message: 'Method not found' } })
  }
})`

test('options previews are read-only and every setup method sends only ordered edits', async (t) => {
  const additionalDirectories = [tmpdir()]
  const server = {
    name: 'example',
    command: process.execPath,
    args: [],
    env: [],
  }
  const { s, a, cwd, call, id } = await fixture(t, {
    args: ['-e', peer],
    additionalDirectories,
    mcpServers: [server],
    systemPrompt: { mode: 'append', text: 'test' },
  })
  const preview = await call('options')
  await call('options', { sid: 'saved' })
  assert.equal(s.db.list().length, 1)
  assert.equal(s.link(a.id, cwd).active.size, 1)
  const edits = new Map<string, string | boolean>([
    ['fast', false],
    ['model', 'b'],
  ])
  const configOptions = initialValues(preview.configOptions!, edits)
  assert.deepEqual(configOptions, [
    { configId: 'model', value: 'b' },
    { configId: 'fast', type: 'boolean', value: false },
  ])
  assert.deepEqual(
    initialValues(preview.configOptions!, new Map([['model', 'a']])),
    [],
  )
  const created = await call('new', { configOptions })
  const loaded = await call('open', {
    sid: 'saved',
    mode: 'load',
    configOptions,
  })
  const resumed = await call('open', {
    sid: 'other',
    mode: 'resume',
    configOptions,
  })
  for (const chat of [created, loaded, resumed]) {
    const state = (await call('state', { id: chat.id })).session!
    assert.deepEqual(
      state.configOptions?.map((o) => o.currentValue),
      ['b', true],
    )
    await assert.rejects(
      call('config', {
        id: chat.id,
        session: 'dsh',
        revision: state.revision,
        modeId: 'code',
      }),
      /模式/,
    )
  }
  await assert.rejects(call('open', { id: loaded.id, configOptions }), /已激活/)
  const messages = JSON.parse((await s.prompt(id, { text: 'log' })).answer)
  assert.deepEqual(
    messages[0].params.clientCapabilities.session.configOptions.boolean,
    {},
  )
  const workspace = { cwd, additionalDirectories }
  const setup = {
    ...workspace,
    mcpServers: [server],
    systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'test' }] },
  }
  assert.deepEqual(messages.slice(1), [
    { method: 'session/new', params: setup },
    { method: 'session/options', params: workspace },
    { method: 'session/options', params: { ...workspace, sessionId: 'saved' } },
    { method: 'session/new', params: { ...setup, configOptions } },
    {
      method: 'session/load',
      params: { ...setup, sessionId: 'saved', configOptions },
    },
    {
      method: 'session/resume',
      params: { ...setup, sessionId: 'other', configOptions },
    },
  ])
})

test('unsupported, duplicate and malformed options never reach the agent', async (t) => {
  const { s, a, cwd, call } = await fixture(t, {}, true)
  const link = s.link(a.id, cwd)
  const requests = t.mock.method(link, 'request')
  const entry = { configId: 'model', value: 'a' }
  await assert.rejects(call('options'), /不支持/)
  await assert.rejects(call('new', { configOptions: [entry] }), /不支持/)
  await assert.rejects(call('new', { configOptions: [entry, entry] }), ZodError)
  for (const value of [
    null,
    {},
    [{ configId: 'fast', value: false }],
    [{ ...entry, type: 'boolean' }],
  ]) {
    assert.throws(() => parseCall('new', { configOptions: value }), ZodError)
  }
  link.sc.options = {}
  await assert.rejects(call('options', { sid: 'saved' }), /无法恢复/)
  link.children.patch('root', { sessionId: 'child' }, false)
  await assert.rejects(call('options', { sid: 'child' }), /子 Agent/)
  assert.equal(requests.mock.callCount(), 0)
})

test('native bind forwards initial options and legacy mode switching still works alone', async (t) => {
  const { s, a, cwd } = await fixture(t, { args: ['-e', peer] })
  const session = 'host'
  const live = {
    id: session,
    session: {},
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => ({ provider: 'native', model: 'old' }),
      select() {},
    },
  }
  const bridge = new NativeBridge(
    fakeHost({
      llm: { registerAdapter() {} },
      on() {},
      agents: new Map([[session, live]]),
      workingDirectory: { get: () => cwd, host: () => null },
      sessionController: {
        prompt: async () => {},
        resolveAgent: async () => ({ agent: live }),
      },
    }),
    s,
  )
  const row = await bridge.call('bind', {
    session,
    agent: a.id,
    fresh: true,
    cwd,
    configOptions: [{ configId: 'model', value: 'b' }],
  })
  assert.ok(row)
  const link = s.link(a.id, cwd)
  const state = link.sessions.get(row.sid)!
  assert.equal(state.configOptions?.[0].currentValue, 'b')
  link.update(row.sid, {
    sessionUpdate: 'config_option_update',
    configOptions: [],
  })
  await bridge.call('config', {
    session,
    id: row.id,
    revision: state.revision,
    modeId: 'code',
  })
  assert.equal(state.modes?.currentModeId, 'code')
})

test('relative stdio executables are rejected on save and before sending legacy entries', async (t) => {
  const { s, a, cwd, call } = await fixture(t)
  const server = { name: 'invalid', command: './demo', args: [], env: [] }
  await assert.rejects(
    call('add', { name: 'bad', command: 'agent', mcpServers: [server] }),
    /绝对路径/,
  )
  const link = s.link(a.id, cwd)
  link.agent.mcpServers.push(server)
  const requests = t.mock.method(link, 'request')
  await assert.rejects(call('new'), /绝对路径/)
  assert.equal(requests.mock.callCount(), 0)
})
