import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  Updates,
  parsePendingBuilds,
  type UpdateManager,
} from '../src/host/updates.js'
import { newer } from '../src/shared/updates.js'
import { parseCall } from '../src/shared/contracts.js'

const dir = () => mkdtempSync(join(tmpdir(), 'acp-version-'))
const name = 'dsh-acp-switch'
const manifest = {
  name,
  version: '0.10.0',
  dsh: { bundle: { patch: 'bundle' } },
}
const sha = 'a'.repeat(40)
const buildKey = `dsh-acp-switch@https://codeload.github.com/NateYip/dsh-acp-switch/tar.gz/${sha}`
const indexPayload = {
  format: 1,
  plugins: [
    {
      name,
      versions: [
        {
          version: '0.10.0',
          source: {
            type: 'git',
            url: 'https://github.com/NateYip/dsh-acp-switch',
            commit: sha,
          },
        },
        {
          version: '0.9.0',
          source: {
            type: 'git',
            url: 'https://github.com/NateYip/dsh-acp-switch',
            commit: 'b'.repeat(40),
          },
        },
      ],
    },
  ],
}

test('only stable upgrades are offered, and clients cannot submit an install spec or build list', () => {
  assert(newer('0.10.0', '0.9.9'))
  for (const v of ['0.9.9', '0.8.0', '1.0.0-beta', '1.0', '01.1.1'])
    assert(!newer(v, '0.9.9'))
  assert.throws(() =>
    parseCall('updates', { action: 'install', spec: 'other' }),
  )
  assert.throws(() =>
    parseCall('updates', {
      action: 'install',
      token: '00000000-0000-4000-8000-000000000000',
      approvedBuilds: ['evil'],
    }),
  )
})

test('parsePendingBuilds reads undecided allowBuilds keys from pnpm-workspace.yaml', () => {
  const yaml = [
    'packages:',
    '  - .',
    'allowBuilds:',
    `  ${buildKey}: set this to true or false`,
    "  'quoted@1.0.0': 'set this to true or false'",
    '  "double@2.0.0": "set this to true or false" # comment',
    '  already-ok@1.0.0: true',
    '  denied@1.0.0: false',
    '  wildcard-*@1.0.0: set this to true or false',
    'nodeLinker: hoisted',
    '  ignored-after-section: set this to true or false',
  ].join('\n')
  assert.deepEqual(parsePendingBuilds(yaml), [
    buildKey,
    'quoted@1.0.0',
    'double@2.0.0',
  ])
})

test('local auto checks are opt-in, serialized and persisted; local links are never replaced', async (t) => {
  const file = dir()
  const get = () =>
    ({
      listBundles: async () => [{ name, source: 'link:/local', version: '0.7.0' }],
    }) as unknown as UpdateManager
  const calls = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/docs/index.json')) return new Response('', { status: 404 })
    assert(url.endsWith('/master/package.json'))
    return Response.json(manifest)
  })
  const u = new Updates(file, get, () => false, () => [])
  assert.equal((await u.run({ action: 'status' })).auto, false)
  assert.equal(calls.mock.callCount(), 0)
  const [a, b] = await Promise.all([
    u.run({ action: 'enable' }),
    u.run({ action: 'status' }),
  ])
  assert.equal(a.token, undefined)
  assert.equal(b.latest, '0.10.0')
  await new Updates(file, get, () => false, () => []).run({ action: 'status' })
  assert.equal(calls.mock.callCount(), 2)
  await u.run({ action: 'disable' })
  assert.equal((await u.run({ action: 'check' })).auto, false)
  assert.equal(calls.mock.callCount(), 4)
})

test('Git check prefers docs/index.json without calling api.github.com and supports build-script approval', async (t) => {
  let busy = true
  const seenOptions: { spec?: string; approvedBuilds?: string[] }[] = []
  const manager: UpdateManager = {
    listBundles: async () => [
      {
        name,
        source: `github:NateYip/dsh-acp-switch#${'c'.repeat(40)}`,
        version: '0.7.0',
        update: 'git',
      },
    ],
    async listVersions() {
      throw Error()
    },
    async updateBundle(n, v, options) {
      assert.equal(n, name)
      assert.equal(v, manifest.version)
      seenOptions.push(options)
      if (!options.approvedBuilds) {
        return {
          step: 'install',
          result: { application: 'failed', pendingBuilds: [buildKey] },
        }
      }
      assert.deepEqual(options.approvedBuilds, [buildKey])
      return { step: 'install', result: { application: 'applied' } }
    },
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert(!url.includes('api.github.com'))
    if (url.endsWith('/docs/index.json')) return Response.json(indexPayload)
    assert(url.endsWith(`/${sha}/package.json`))
    return Response.json(manifest)
  })
  const u = new Updates(
    dir(),
    () => manager,
    () => busy,
    () => [],
  )
  const checked = await u.run({ action: 'check' })
  assert.equal(checked.latest, '0.10.0')
  assert.equal(checked.busy, true)
  assert(checked.token)
  // Busy session blocks installation while preserving token.
  const blocked = await u.run({ action: 'install', token: checked.token })
  assert.equal(blocked.outcome, 'busy')
  assert.equal(blocked.busy, true)
  assert.equal(blocked.token, checked.token)
  // Once idle, first install returns pendingBuilds + fresh token.
  busy = false
  const pending = await u.run({ action: 'install', token: checked.token })
  assert.equal(pending.outcome, 'pending')
  assert.deepEqual(pending.pendingBuilds, [buildKey])
  assert(pending.token && pending.token !== checked.token)
  // Approving builds passes server-owned approvedBuilds to updateBundle.
  const applied = await u.run({
    action: 'install',
    token: pending.token,
    approveBuilds: true,
  })
  assert.equal(applied.outcome, 'applied')
  assert.equal(applied.current, '0.10.0')
  assert.deepEqual(seenOptions, [
    { spec: `git+https://github.com/NateYip/dsh-acp-switch.git#${sha}` },
    {
      spec: `git+https://github.com/NateYip/dsh-acp-switch.git#${sha}`,
      approvedBuilds: [buildKey],
    },
  ])
})

test('HMR self-unload recovers pendingBuilds and applied outcome without stale writes from disposed instance', async (t) => {
  const file = dir()
  let installedVersion = '0.7.0'
  let diskPending: string[] = []
  let resolveOldInstall!: (value: {
    step: string
    result: { application: string; pendingBuilds?: string[] }
  }) => void

  const manager: UpdateManager = {
    listBundles: async () => [
      {
        name,
        source: `github:NateYip/dsh-acp-switch#${'c'.repeat(40)}`,
        version: installedVersion,
        update: 'git',
      },
    ],
    async listVersions() {
      throw Error()
    },
    updateBundle(_n, _v, options) {
      if (!options.approvedBuilds) {
        return new Promise((resolve) => {
          resolveOldInstall = resolve
        })
      }
      installedVersion = '0.10.0'
      diskPending = []
      return new Promise(() => {})
    },
  }

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/docs/index.json')) return Response.json(indexPayload)
    return Response.json(manifest)
  })

  const first = new Updates(
    file,
    () => manager,
    () => false,
    () => diskPending,
  )
  const { token } = await first.run({ action: 'check' })
  assert(token)

  // Start install on first instance, then simulate HMR unloading it while pnpm records pendingBuilds.
  const firstInstall = first.run({ action: 'install', token })
  await new Promise((r) => setTimeout(r, 20))
  first.dispose()
  diskPending = [buildKey]

  // Restored old-version instance starts up and handles status.
  const restored = new Updates(
    file,
    () => manager,
    () => false,
    () => diskPending,
  )
  const recovered = await restored.run({ action: 'status' })
  assert.equal(recovered.outcome, 'pending')
  assert.deepEqual(recovered.pendingBuilds, [buildKey])
  assert(recovered.token)

  // Late resolution of old disposed instance must not overwrite updates.json.
  resolveOldInstall({
    step: 'install',
    result: { application: 'failed', pendingBuilds: [buildKey] },
  })
  await firstInstall

  // User approves build scripts on restored instance -> HMR loads new v0.10.0 instance.
  void restored.run({
    action: 'install',
    token: recovered.token,
    approveBuilds: true,
  })
  await new Promise((r) => setTimeout(r, 20))
  restored.dispose()

  const upgraded = new Updates(
    file,
    () => manager,
    () => false,
    () => diskPending,
  )
  const finalState = await upgraded.run({ action: 'status' })
  assert.equal(finalState.current, '0.10.0')
  assert.equal(finalState.outcome, 'applied')
  assert.equal(finalState.token, undefined)
})

test('Git fallback to api.github.com requires pinned origin, idle state and one-use confirmation', async (t) => {
  let busy = true,
    limited = true
  const manager: UpdateManager = {
    listBundles: async () => [
      {
        name,
        source: 'github:NateYip/dsh-acp-switch',
        version: '0.7.0',
        update: 'git',
      },
    ],
    async listVersions() {
      throw Error()
    },
    async updateBundle(n, v, options) {
      assert.equal(n, name)
      assert.equal(v, manifest.version)
      assert.deepEqual(options, {
        spec: `git+https://github.com/NateYip/dsh-acp-switch.git#${sha}`,
      })
      return { step: 'install', result: { application: 'restart-required' } }
    },
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/docs/index.json')) return new Response('', { status: 404 })
    if (url.includes('api.github')) {
      assert(url.endsWith('/commits/master'))
      return new Response(sha, { status: limited ? 403 : 200 })
    }
    assert(url.endsWith(`/${limited ? 'master' : sha}/package.json`))
    return Response.json(manifest)
  })
  const u = new Updates(
    dir(),
    () => manager,
    () => busy,
    () => [],
  )
  assert.equal((await u.run({ action: 'check' })).token, undefined)
  limited = false
  const { token } = await u.run({ action: 'check' })
  assert(token)
  const install = () => u.run({ action: 'install', token })
  assert.equal((await install()).outcome, 'busy')
  busy = false
  assert.equal((await install()).outcome, 'restart')
  assert.equal((await install()).outcome, 'failed')
})

test('registry filters incompatible releases and surfaces lookup failures', async () => {
  let offline = false
  const manager: UpdateManager = {
    listBundles: async () => [{ name, update: 'registry', version: '0.7.0' }],
    async listVersions() {
      if (offline) throw Error()
      return {
        status: 'listed',
        versions: [
          {
            version: '1.0.0',
            bundle: true,
            prerelease: false,
            incompatible: {},
          },
          { version: '0.8.0', bundle: true, prerelease: false },
        ],
      }
    },
    async updateBundle() {
      throw Error()
    },
  }
  const u = new Updates(
    dir(),
    () => manager,
    () => false,
    () => [],
  )
  assert.equal((await u.run({ action: 'check' })).latest, '0.8.0')
  offline = true
  const failed = await u.run({ action: 'check' })
  assert(failed.error)
  assert.equal(failed.token, undefined)
})
