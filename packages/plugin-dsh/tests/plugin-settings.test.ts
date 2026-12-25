import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeHost } from './fixture.js'
import { NativeBridge } from '../src/host/bridge.js'
import { registerRpc } from '../src/host/rpc.js'
import { Config, createPreferences } from '../src/host/preferences.js'
import type { SignalHandler } from '../src/host/dsh.js'
import { Service } from '../src/core/service.js'
import { defaults } from '../src/shared/preferences.js'
import type { Rpc, Results } from '../src/shared/contracts.js'
import { channel, rpcError } from '../src/ui/api/channel.js'
import type { UiContext } from '../src/ui/types.js'

test('tool details default to on and an explicit opt-out survives reload', async () => {
  let saved: Record<string, unknown> = {}
  const prefs = createPreferences(
    {
      fiber: { entry: {} },
      get: () => ({
        async edit(_, change) {
          saved = change(saved, {})
        },
      }),
    },
    Config({}),
  )
  assert.equal(prefs.get().shareToolDetails, true)
  await prefs.save({ ...prefs.get(), shareToolDetails: false }, prefs.get())
  assert.equal(
    createPreferences({}, Config(saved)).get().shareToolDetails,
    false,
  )
})

test('root settings work without a session, never launch an agent and share preferences with composers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-settings-'))
  const service = new Service(dir)
  t.after(async () => {
    await service.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  let handle!: SignalHandler
  const host = fakeHost({
    on() {},
    llm: { registerAdapter() {} },
    connection: {
      rpc: {
        handle(_, fn) {
          handle = fn
        },
      },
    },
  })
  const bridge = new NativeBridge(host, service)
  let preferences = defaults
  registerRpc(host, bridge, async () => undefined, {
    get: () => preferences,
    async save(next, previous) {
      assert.deepEqual(previous, preferences)
      preferences = next
    },
  })
  const signal = new AbortController().signal
  for (const method of ['settings', 'savePreferences']) {
    const result = await handle(method, {}, signal)
    assert(!result.ok && result.error.code === 'acp/forbidden')
  }
  const rpc: Rpc = async (method, data) => {
    const result = await handle(method, data, signal, {
      principal: { kind: 'owner' },
    })
    if (!result.ok) throw rpcError(result.error)
    return result.value as Results[typeof method]
  }
  let opened = ''
  const ctx = {
    get: () => ({
      openBundle(pkg: string) {
        opened = pkg
      },
    }),
  } as unknown as UiContext
  const bus = channel(ctx, null, rpc)
  bus.openSettings?.()
  assert.equal(opened, 'dsh-acp-switch')
  await bus.refresh()
  assert.deepEqual(bus.get().preferences, defaults)
  assert.equal((await bus.run('bind', { agent: 'forbidden' })).ok, false)
  assert.equal(
    (await bus.run('add', { name: 'Example', command: 'test-agent', args: [] }))
      .ok,
    true,
  )
  const agent = bus.get().agents[0]
  assert(agent)
  bus.show('edit', agent.id)
  assert(
    (
      await bus.run('editAgent', {
        name: 'Changed',
        command: 'test-agent',
        args: [],
      })
    ).ok,
  )
  assert.equal(bus.get().agents[0].name, 'Changed')
  const next = {
    ...defaults,
    defaultAgent: agent.id,
    showUsage: false,
    follow: true,
  }
  assert((await bus.run('savePreferences', { previous: defaults, next })).ok)
  assert.deepEqual((await rpc('menu', { session: 'idle' })).preferences, next)
  const blocked = await bus.run('removeAgent', { agent: agent.id })
  assert(!blocked.ok && blocked.error.code === 'acp/defaultAgent')
  assert(
    (await bus.run('savePreferences', { previous: next, next: defaults })).ok,
  )
  assert((await bus.run('removeAgent', { agent: agent.id })).ok)
  assert.deepEqual(bus.get().agents, [])
  assert.equal(service.links.size, 0)
  assert.deepEqual(service.db.list(), [])
})
