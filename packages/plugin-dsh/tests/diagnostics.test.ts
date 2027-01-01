import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import { registerRpc } from '../src/host/rpc.js'
import { defaults } from '../src/shared/preferences.js'
import type { Results } from '../src/shared/contracts.js'
import { fakeHost, fixture } from './fixture.js'

test('diagnostics RPC reads redacted logs, builds issue URL, and clears local log file', async (t) => {
  const { s, cwd } = await fixture(t)
  let handle!: (
    method: string,
    data: unknown,
    signal: AbortSignal,
    peer?: { principal?: { kind?: string } },
  ) => Promise<{ ok: boolean; value?: unknown; error?: unknown }>

  const host = fakeHost({
    llm: { registerAdapter() {} },
    on() {},
    connection: {
      rpc: {
        handle(_path, fn) {
          handle = fn as typeof handle
        },
      },
    },
  })
  const bridge = new NativeBridge(host, s)
  const dispose = registerRpc(
    host,
    bridge,
    async () => undefined,
    {
      get: () => ({ ...defaults }),
      save: async () => undefined,
    },
  )
  t.after(dispose)

  assert.ok(existsSync(join(cwd, 'diagnostics.log')))

  const failed = await handle(
    'nonexistent',
    {},
    AbortSignal.timeout(5000),
    { principal: { kind: 'owner' } },
  )
  assert.equal(failed.ok, false)

  const read = await handle(
    'diagnostics',
    { action: 'read', locale: 'zh' },
    AbortSignal.timeout(5000),
    { principal: { kind: 'owner' } },
  )
  assert.equal(read.ok, true)
  const result = read.value as Results['diagnostics']
  assert.equal(result.maxEntries, 1000)
  assert.ok(result.count >= 2)
  assert.ok(
    result.entries.some(
      (entry) =>
        entry.scope === 'link' &&
        entry.event === 'initialized' &&
        (entry.data?.promptCapabilities as { image?: boolean })?.image === true,
    ),
  )
  assert.ok(
    result.entries.some(
      (entry) => entry.scope === 'rpc' && entry.event === 'error',
    ),
  )
  assert.match(result.text, /dsh-acp-switch v/)
  assert.match(result.text, /link\/initialized/)

  const issue = new URL(result.issueUrl)
  assert.equal(
    issue.origin + issue.pathname,
    'https://github.com/NateYip/dsh-acp-switch/issues/new',
  )
  assert.match(issue.searchParams.get('body') ?? '', /link\/initialized/)

  const cleared = await handle(
    'diagnostics',
    { action: 'clear', locale: 'en' },
    AbortSignal.timeout(5000),
    { principal: { kind: 'owner' } },
  )
  assert.equal(cleared.ok, true)
  const afterClear = cleared.value as Results['diagnostics']
  assert.equal(afterClear.count, 0)
  assert.deepEqual(afterClear.entries, [])
})
