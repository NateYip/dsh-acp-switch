import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { Service } from '../src/core/service.js'
import { SessionBinding } from '../src/host/session-binding.js'
import { fakeHost } from './fixture.js'

test(
  'switching agents keeps the project cwd without resolving npx from the project',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'acp cwd-')))
    const service = new Service(join(root, 'state'))
    t.after(() => service.dispose())
    let cwd = ''
    const session = 'switch'
    const live = {
      id: session,
      session: {},
      status: 'idle',
      inbox: { nextTurn: [], nextStep: [] },
      model: {
        current: () => ({ provider: 'native', model: 'test' }),
        select() {},
      },
    }
    const binding = new SessionBinding(
      fakeHost({
        workingDirectory: { get: () => cwd, host: () => null },
        agents: new Map([[session, live]]),
        sessionController: {
          resolveAgent: async () => ({ agent: live }),
          prompt: async () => {},
        },
      }),
      service,
    )
    const probe = `#!/usr/bin/env node
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {method, params, id} = JSON.parse(line)
  if (id == null) return
  const result = method === 'initialize' ? {protocolVersion:params.protocolVersion,agentCapabilities:{}}
    : {sessionId:JSON.stringify([params.cwd, process.cwd(), process.env.PWD, ...process.argv.slice(2)])}
  console.log(JSON.stringify({jsonrpc:'2.0', id, result}))
})`
    const direct = join(root, 'direct')
    const uvx = join(root, 'uvx')
    for (const path of [direct, uvx])
      writeFileSync(path, probe, { mode: 0o700 })
    const a = service.db.add({ name: 'Direct', command: direct })
    const b = service.db.add({
      name: 'Npx',
      registryId: 'test-npx',
      command: join(dirname(process.execPath), 'npx'),
      args: ['--yes', 'acp-probe', 'two words'],
      env: {
        npm_config_offline: 'true',
        npm_config_cache: join(root, 'cache'),
      },
    })
    const c = service.db.add({
      name: 'Uvx',
      registryId: 'test-uvx',
      command: uvx,
      args: ['tool'],
    })
    const launcher = (id: string) => join(service.db.dir, 'launchers', id)
    const install = (dir: string, script: string) => {
      const bin = join(dir, 'node_modules', '.bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'acp-probe'), script, { mode: 0o700 })
    }
    install(launcher(b.id), probe)
    for (const name of ["project A's $files", 'project B']) {
      cwd = join(root, name)
      install(cwd, '#!/bin/sh\nexit 1\n')
      for (const agent of [a, b, c]) {
        const row = await binding.bind({ session, agent: agent.id })
        const args =
          agent === b
            ? ['two words']
            : agent === c
              ? ['--project', launcher(c.id), 'tool']
              : []
        assert.deepEqual(
          JSON.parse(row!.sid),
          [cwd, cwd, cwd, ...args],
          agent.name,
        )
      }
    }
  },
)
