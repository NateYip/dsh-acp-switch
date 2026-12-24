import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Updates, type UpdateManager } from '../src/host/updates.js'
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

test('only stable upgrades are offered, and clients cannot submit an install spec', () => {
  assert(newer('0.10.0', '0.9.9'))
  for (const v of ['0.9.9', '0.8.0', '1.0.0-beta', '1.0', '01.1.1'])
    assert(!newer(v, '0.9.9'))
  assert.throws(() =>
    parseCall('updates', { action: 'install', spec: 'other' }),
  )
})

test('local auto checks are opt-in, serialized and persisted; local links are never replaced', async (t) => {
  const file = dir()
  const get = () =>
    ({
      listBundles: async () => [{ name, source: 'link:/local', version: '0.7.0' }],
    }) as unknown as UpdateManager
  const calls = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert(url.endsWith('/master/package.json'))
    return Response.json(manifest)
  })
  const u = new Updates(file, get, () => false)
  assert.equal((await u.run({ action: 'status' })).auto, false)
  assert.equal(calls.mock.callCount(), 0)
  const [a, b] = await Promise.all([
    u.run({ action: 'enable' }),
    u.run({ action: 'status' }),
  ])
  assert.equal(a.token, undefined)
  assert.equal(b.latest, '0.10.0')
  await new Updates(file, get, () => false).run({ action: 'status' })
  assert.equal(calls.mock.callCount(), 1)
  await u.run({ action: 'disable' })
  assert.equal((await u.run({ action: 'check' })).auto, false)
  assert.equal(calls.mock.callCount(), 2)
})

test('Git install requires pinned origin, idle state and one-use confirmation', async (t) => {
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
  )
  assert.equal((await u.run({ action: 'check' })).latest, '0.8.0')
  offline = true
  const failed = await u.run({ action: 'check' })
  assert(failed.error)
  assert.equal(failed.token, undefined)
})
