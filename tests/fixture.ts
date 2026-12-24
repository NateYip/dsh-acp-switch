import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Service } from '../src/core/service.js'
import type { TestContext } from 'node:test'
import type { ServiceMethod } from '../src/core/service.js'
import type { Params } from '../src/shared/contracts.js'
import type { AgentInput } from '../src/shared/schemas.js'
import type { Host, OptionalServices } from '../src/host/dsh.js'
export function fakeHost(overrides: Partial<Host & OptionalServices>): Host {
  const unused = (): never => {
    throw Error('Unexpected call to DSH')
  }
  return {
    get: (name) => overrides[name],
    inject(_, apply) {
      if (overrides.tools) apply({ tools: overrides.tools })
    },
    tools: { register: unused },
    llm: { registerAdapter: unused },
    on: unused,
    agents: new Map(),
    workingDirectory: { get: unused, host: unused },
    sessionController: { resolveAgent: unused, prompt: unused },
    webServer: { register: unused },
    connection: { rpc: { handle: unused } },
    effect: unused,
    ...overrides,
  }
}
export async function fixture(
  t: TestContext,
  opts: Partial<AgentInput> = {},
  minimal = false,
) {
  const cwd = mkdtempSync(join(tmpdir(), 'acp-switch-'))
  const s = new Service(cwd)
  t.after(() => s.dispose())
  const a = await s.call('add', {
    name: 'Fixture',
    command: process.execPath,
    args: [
      '--import',
      import.meta.resolve('tsx'),
      resolve('tests/agent.ts'),
      ...(minimal ? ['minimal'] : []),
    ],
    ...opts,
  })
  const call = <K extends ServiceMethod>(
    method: K,
    ...args: {} extends Params<K> ? [p?: Params<K>] : [p: Params<K>]
  ) => s.call(method, { agent: a.id, cwd, ...args[0] } as Params<K>)
  const row = await call('new')
  const { id } = row
  async function question() {
    for (let i = 0; i < 150; i++) {
      const q = (await call('state', { id })).questions[0]
      if (q) return q
      await delay(10)
    }
    throw new Error('等待请求超时')
  }
  return { s, a, row, cwd, id, call, question }
}
