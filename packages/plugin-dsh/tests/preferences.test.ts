import assert from 'node:assert/strict'
import test from 'node:test'
import { Config, createPreferences } from '../src/host/preferences.js'
import { defaults, preferenceSchema } from '../src/shared/preferences.js'

test('DSH supplies live preference fields and the same defaults as the RPC boundary', () => {
  const config = Config()
  const prefs = createPreferences({}, config)
  assert.deepEqual(prefs.get(), defaults)
  for (const key of Object.keys(defaults)) {
    assert.equal(Config.dict![key].meta.volatile, true, key)
  }
  assert.equal(config.idleReleaseMinutes.get(), 15)
  for (const idleReleaseMinutes of [0, 1, 1440]) {
    assert.equal(
      Config({ idleReleaseMinutes }).idleReleaseMinutes.get(),
      idleReleaseMinutes,
    )
    assert(
      preferenceSchema.safeParse({ ...defaults, idleReleaseMinutes }).success,
    )
  }
  for (const idleReleaseMinutes of [-1, 1441, 1.5]) {
    assert.throws(() => Config({ idleReleaseMinutes }))
    assert(
      !preferenceSchema.safeParse({ ...defaults, idleReleaseMinutes }).success,
    )
  }
  for (const gatewayPort of [1024, 65535]) {
    assert.equal(Config({ gatewayPort }).gatewayPort.get(), gatewayPort)
    assert(preferenceSchema.safeParse({ ...defaults, gatewayPort }).success)
  }
  for (const gatewayPort of [1023, 65536, 1024.5]) {
    assert.throws(() => Config({ gatewayPort }))
    assert(!preferenceSchema.safeParse({ ...defaults, gatewayPort }).success)
  }
  assert(
    !preferenceSchema.safeParse({ ...defaults, token: 'not allowed' }).success,
  )
})

test('save preserves unrelated fields and rejects a stale snapshot inside the editor lock', async () => {
  const entry = {}
  const config = Config({})
  let raw: Record<string, unknown> = { future: 123 }
  const prefs = createPreferences(
    {
      fiber: { entry },
      get(name) {
        assert.equal(name, 'configEditor')
        return {
          async edit(target, change) {
            assert.equal(target, entry)
            raw = change(raw, {})
            Object.assign(config, Config({ ...raw }))
          },
        }
      },
    },
    config,
  )
  const next = {
    ...defaults,
    defaultAgent: 'agent',
    gatewayPort: 39101,
    idleReleaseMinutes: 0,
  }
  await prefs.save(next, defaults)
  assert.deepEqual(
    { ...raw },
    {
      future: 123,
      defaultAgent: 'agent',
      idleReleaseMinutes: 0,
      gatewayPort: 39101,
    },
  )
  assert.deepEqual(prefs.get(), next)
  raw.follow = true
  await assert.rejects(prefs.save(defaults, next), {
    code: 'acp/preferenceConflict',
  })
  assert.equal(raw.follow, true)
  assert.equal(raw.defaultAgent, 'agent')
})

test('missing or rejecting DSH editor never pretends to save preferences', async () => {
  const next = { ...defaults, showChildren: false }
  const config = Config({})
  await assert.rejects(createPreferences({}, config).save(next, defaults), {
    code: 'acp/preferenceUnavailable',
  })
  const prefs = createPreferences(
    {
      fiber: { entry: {} },
      get: () => ({
        async edit() {
          throw Error('overridden')
        },
      }),
    },
    config,
  )
  await assert.rejects(prefs.save(next, defaults), /overridden/)
  assert.deepEqual(prefs.get(), defaults)
})
