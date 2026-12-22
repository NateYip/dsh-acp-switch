import test from 'node:test'
import assert from 'node:assert/strict'
import {
  modelCatalog,
  modelControls,
  selectionChange,
} from '../src/shared/model-options.js'
import { attachModels } from '../src/ui/adapters/model-directory.js'
import { NativeBridge } from '../src/host/bridge.js'
import { fixture, fakeHost } from './fixture.js'

import type { Config } from '../src/shared/events.js'
import type { Catalog, Selection } from '../src/shared/model-options.js'
import type {
  ModelBus,
  ModelState,
} from '../src/ui/adapters/model-directory.js'
import type { RpcResult } from '../src/shared/contracts.js'
const config = {
  revision: 'first',
  configOptions: [
    {
      id: 'engine',
      category: 'model',
      type: 'select',
      name: 'Model',
      currentValue: 'one',
      options: [
        {
          group: 'first',
          name: 'Local',
          options: [{ name: 'One', value: 'one' }],
        },
        {
          group: 'second',
          name: 'Remote',
          options: [{ name: 'Two', value: 'vendor/two' }],
        },
      ],
    },
    {
      id: 'depth',
      category: 'thought_level',
      name: 'Depth',
      type: 'select',
      currentValue: 'mid',
      options: [
        { name: 'Medium', value: 'mid' },
        { name: 'High', value: 'hi' },
      ],
    },
  ],
} satisfies Config
test('grouped models use agent-owned IDs and do not carry effort across models', () => {
  const catalog = modelCatalog('chat', 'Fixture', config)
  const [first, second] = catalog.groups
  assert.equal(first.name, 'Local')
  assert.equal(second.models[0].reasoning, undefined)
  assert.equal(first.models[0].reasoning!.efforts[0].name, 'Medium')
  assert.deepEqual(
    selectionChange(catalog, config, {
      ...catalog.current,
      reasoningEffort: 'hi',
    }),
    { configId: 'depth', value: 'hi' },
  )
  assert.deepEqual(
    selectionChange(catalog, config, {
      provider: second.id,
      model: 'vendor/two',
      reasoningEffort: 'mid',
    }),
    { configId: 'engine', value: 'vendor/two' },
  )
  assert.throws(() =>
    selectionChange(catalog, config, {
      ...catalog.current,
      reasoningEffort: 'max',
    }),
  )
  assert.throws(() =>
    selectionChange(catalog, config, { ...catalog.current, provider: 'other' }),
  )
})
test('default-only agents require no write, optional effort switches retain boolean types', () => {
  const fixed = modelCatalog('chat', 'Agent', {})
  assert.equal(fixed.groups[0].models[0].name, '默认模型')
  assert.equal(selectionChange(fixed, {}, fixed.current), null)
  const toggle: Partial<Config> = {
    configOptions: [
      {
        id: 'reasoning_effort',
        name: 'effort',
        type: 'boolean',
        currentValue: false,
      },
    ],
  }
  const catalog = modelCatalog('chat', 'Agent', toggle)
  assert.equal(catalog.current.reasoningEffort, 'false')
  assert.deepEqual(
    selectionChange(catalog, toggle, {
      ...catalog.current,
      reasoningEffort: 'true',
    }),
    { configId: 'reasoning_effort', value: true },
  )
  assert.equal(
    modelControls([
      {
        id: 'context_size',
        category: 'model_config',
        type: 'select',
        name: 'context',
        currentValue: 'a',
        options: [],
      },
    ]).effort,
    undefined,
  )
  assert.equal(
    modelControls([
      {
        id: 'model',
        category: 'mode',
        type: 'select',
        name: 'mode',
        currentValue: 'a',
        options: [],
      },
    ]).model,
    undefined,
  )
})
function observable<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    set(next: T) {
      value = next
      listeners.forEach((f) => f())
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
test('native composer and /model share a temporary directory, isolated from other sessions', async () => {
  const native = {
    groups: [],
    current: { provider: 'native', model: 'dsh', reasoningEffort: 'high' },
  }
  class Directory {
    store = observable<Catalog>(native)
    async load() {
      return this.store.getSnapshot()
    }
    async select(_selection: Selection): Promise<RpcResult<void>> {
      throw Error('must not save ACP as a native provider')
    }
  }
  const directory = new Directory(),
    other = new Directory()
  const state = observable<ModelState>({
    agents: [{ id: 'a', name: 'A' }],
    selected: { agent: 'a', id: 'chat' },
    config,
  })
  const calls: unknown[] = []
  const bus: ModelBus = {
    get: state.getSnapshot,
    subscribe: state.subscribe,
    refresh: async () => {},
    run: async (method, p) => {
      calls.push([method, p])
      state.set({
        ...bus.get(),
        config: {
          revision: 'second',
          configOptions: [
            { ...config.configOptions[0], currentValue: 'vendor/two' },
          ],
        },
      })
      return { ok: true, value: undefined }
    },
  }
  const detach = attachModels(directory, bus)
  const second = attachModels(directory, bus)
  detach()
  const catalog = await directory.load()
  assert.equal(catalog.current!.model, 'one')
  directory.store.set({
    ...native,
    current: { provider: 'acp-switch', model: 'ACP · A' },
  })
  assert.equal(directory.store.getSnapshot().current!.model, 'one')
  assert.equal(
    (
      await directory.select({
        provider: catalog.groups[1].id,
        model: 'vendor/two',
      })
    ).ok,
    true,
  )
  assert.deepEqual(calls, [
    [
      'config',
      {
        id: 'chat',
        revision: 'first',
        configId: 'engine',
        value: 'vendor/two',
      },
    ],
  ])
  assert.equal(directory.store.getSnapshot().current!.model, 'vendor/two')
  assert.equal(
    directory.store.getSnapshot().current!.reasoningEffort,
    undefined,
  )
  assert.equal((await directory.select(catalog.current!)).ok, false)
  state.set({ ...bus.get(), config: null })
  assert.equal(directory.store.getSnapshot().groups[0].models[0].name, '未连接')
  assert.equal(calls.length, 1)
  assert.equal(await other.load(), native)
  second()
  assert.equal(directory.load, Directory.prototype.load)
  assert.equal(directory.select, Directory.prototype.select)
  assert.equal(await directory.load(), native)
})

test('ACP updates invalidate old choices and a multi-agent switch restores native effort', async (t) => {
  const { s, a, cwd, row } = await fixture(t)
  const b = s.db.add({
    name: 'Other',
    command: a.command,
    args: [...a.args, 'minimal'],
  })
  const session = 'dsh-session'
  const original = {
    provider: 'native',
    model: 'original',
    reasoningEffort: 'high',
  }
  let selected: Selection = original
  const live = {
    id: session,
    session: {},
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => selected,
      select: (value: Selection) => {
        selected = value
      },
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
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'native', model: 'default' }),
      },
    }),
    s,
  )
  await bridge.bind({ session, agent: a.id, chat: row.id })
  const menu = () => bridge.call('menu', { session, manage: true, agent: b.id })
  const initial = await menu()
  assert.equal(initial.active, false)
  assert(initial.config?.configOptions)
  assert.equal(initial.config.configOptions[0].currentValue, 'a')
  const set = (revision: string, configId: string, value: string) =>
    bridge.call('config', { session, id: row.id, revision, configId, value })
  await assert.rejects(
    set(initial.config.revision, 'depth', 'invalid'),
    /不支持/,
  )
  await set(initial.config.revision, 'depth', 'high')
  const high = (await menu()).config
  assert(high?.configOptions)
  assert.equal(high.configOptions[1].currentValue, 'high')
  await assert.rejects(
    set(initial.config.revision, 'engine', 'b'),
    /配置已变化/,
  )
  await set(high.revision, 'engine', 'b')
  const changed = (await menu()).config
  assert(changed?.configOptions)
  assert.equal(changed.configOptions.length, 1)
  assert.equal(changed.configOptions[0].currentValue, 'b')
  s.link(a.id, cwd, false)!.update(row.sid, {
    sessionUpdate: 'config_option_update',
    configOptions: [],
  })
  assert.notEqual((await menu()).config!.revision, changed.revision)
  await assert.rejects(set(changed.revision, 'engine', 'a'), /配置已变化/)
  selected = { provider: 'native', model: 'intermediate' }
  await bridge.bind({ session, agent: b.id })
  assert.equal(selected.provider, 'acp-switch')
  assert.equal((await menu()).config!.configOptions, undefined)
  await assert.rejects(set(changed.revision, 'engine', 'a'), /会话已变化/)
  await bridge.bind({ session })
  assert.deepEqual(selected, original)
  assert.equal((await menu()).config, null)
})
