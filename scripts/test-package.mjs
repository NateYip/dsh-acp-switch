import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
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
    'README.md',
    'README_zh-CN.md',
    'dist/index.js',
    'dist/client.js',
    'dist/relay.js',
    'cordis.patch.yml',
    'locale/en.json',
    'locale/zh.json',
    'docs/icons/dsh-acp-switch.svg',
  ]) {
    assert.ok(existsSync(join(root, file)), `Missing ${file}`)
  }
  assert.deepEqual(
    readdirSync(root).filter((entry) => /^readme(\..+)?$/i.test(entry)),
    ['README.md'],
    'Expected README.md to be the only root README.* file for npm',
  )
  const entry = consumer.resolve(name)
  assert.throws(() => createRequire(entry).resolve('@napi-rs/keyring'), {
    code: 'MODULE_NOT_FOUND',
  })
  process.env.DSH_HOME = dir
  const { apply, Config } = await import(pathToFileURL(entry))
  let handle, adapter, preStep
  const session = 'package-test'
  const messages = []
  const tools = new Map()
  const owner = {
    id: session,
    session: { deriveMessages: () => messages },
    status: 'idle',
    inbox: { nextStep: [], nextTurn: [] },
    model: {
      current: () => ({ provider: 'native', model: 'test' }),
      select() {},
    },
  }
  apply(
    {
      agents: new Map([[session, owner]]),
      sessionController: { resolveAgent: async () => ({ agent: owner }) },
      workingDirectory: { host: () => null, get: () => dir },
      on(name, fn) {
        if (name === 'agent/pre-step') preStep = fn
      },
      inject(_, use) {
        use({
          tools: {
            register(tool) {
              tools.set(tool.name, tool)
            },
          },
        })
      },
      llm: {
        registerAdapter(_, value) {
          adapter = value
        },
      },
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
    },
    Config({}),
  )
  const call = (method, params) =>
    handle(method, params, AbortSignal.timeout(10000), {
      principal: { kind: 'owner' },
    })
  const agent = await call('add', {
    name: 'Mock',
    command: process.execPath,
    args: [
      '--import',
      import.meta.resolve('tsx'),
      resolve('packages/plugin-dsh/tests/agent.ts'),
    ],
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
  for (const name of ['list', 'search', 'read'])
    assert.ok(tools.has(`acp_history_${name}`))
  // Exercise the installed host bundle and its adjacent relay, not the source
  // package or a workspace resolution of @acp-switch/core.
  const targetAgent = await call('add', {
    name: 'History',
    command: process.execPath,
    args: [resolve('examples/standalone/agent.mjs')],
  })
  assert.ok(targetAgent.ok)
  const binding = await call('bind', { session, agent: targetAgent.value.id })
  assert.ok(binding.ok)
  const signal = AbortSignal.timeout(15000)
  const input = {
    id: 'now',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'continue' }],
  }
  messages.push(
    { id: 'task', role: 'user', content: 'build' },
    {
      id: 'call',
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'c1', name: 'build' }],
    },
    {
      id: 'result',
      role: 'tool',
      toolCallId: 'c1',
      content: 'BUILD_FAILED',
      isError: true,
    },
    input,
  )
  await preStep(
    {
      agent: owner,
      turn: 1,
      messages: [input],
      modelSelection: { provider: 'acp-switch' },
      signal,
    },
    async () => ({ kind: 'enter' }),
  )
  const model = await adapter.prepareCall('acp-switch', 'History')
  const events = await Array.fromAsync(
    model.stream({ sessionId: session, messages }),
  )
  assert.equal(events.at(-1).type, 'finish')
  const log = await call('history', { id: binding.value.id })
  assert.ok(
    log.ok &&
      log.value.some(
        (e) =>
          e.sessionUpdate === 'tool_call_update' &&
          e.toolCallId === '2' &&
          e.rawOutput === 'BUILD_FAILED',
      ),
  )
  console.log(
    `Verified ${target} without install scripts or optional dependencies`,
  )
} finally {
  await dispose?.()
  rmSync(dir, { recursive: true, force: true })
}
