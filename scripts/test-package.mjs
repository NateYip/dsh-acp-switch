import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import manifest from '../package.json' with { type: 'json' }

const { name, version } = manifest
const dir = mkdtempSync(join(tmpdir(), 'acp-consumer-'))
const file = `${name}-${version}.tgz`
const repository = manifest.repository.url.replace(/^git\+|\.git$/g, '')
const targets = {
  '--published': `${name}@${version}`,
  '--release': `${repository}/releases/download/v${version}/${file}`,
}
const target = targets[process.argv[2]] ?? resolve(file)
let dispose
try {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true }))
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      'add',
      '--ignore-scripts',
      '--no-optional',
      '--registry=https://registry.npmjs.org/',
      target,
    ],
    { cwd: dir, stdio: 'inherit' },
  )
  const consumer = createRequire(join(dir, 'package.json'))
  const root = dirname(consumer.resolve(`${name}/package.json`))
  assert.equal(consumer(`${name}/package.json`).version, version)
  for (const file of [
    'LICENSE',
    'dist/index.js',
    'dist/client.js',
    'cordis.patch.yml',
    'locale/en.json',
    'locale/zh.json',
    'docs/icons/dsh-acp-switch.svg',
  ]) {
    assert.ok(existsSync(join(root, file)), `Missing ${file}`)
  }
  const entry = consumer.resolve(name)
  assert.throws(() => createRequire(entry).resolve('@napi-rs/keyring'), {
    code: 'MODULE_NOT_FOUND',
  })
  process.env.DSH_HOME = dir
  const { apply } = await import(pathToFileURL(entry))
  let handle
  apply({
    on() {},
    inject() {},
    llm: { registerAdapter() {} },
    webServer: { register: () => () => {} },
    connection: {
      rpc: {
        handle(_path, callback) {
          handle = callback
        },
      },
    },
    effect(fn) {
      dispose = fn()
    },
  })
  const call = (method, params) =>
    handle(method, params, AbortSignal.timeout(10000), {
      principal: { kind: 'owner' },
    })
  const agent = await call('add', {
    name: 'Mock',
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), resolve('tests/agent.ts')],
  })
  assert.ok(agent.ok)
  const scope = { agent: agent.value.id, cwd: dir }
  const secret = await call('secret', {
    ...scope,
    name: 'ACP_TEST',
    value: 'dummy',
  })
  assert.equal(secret.error.code, 'acp/keychainUnavailable')
  assert.ok((await call('connect', scope)).ok)
  console.log(
    `Verified ${target} without install scripts or optional dependencies`,
  )
} finally {
  await dispose?.()
  rmSync(dir, { recursive: true, force: true })
}
