// Optional, no model calls: probe a local ACP CLI with an isolated empty home.
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import { MemoryJournal } from '@acp-switch/core'
import { openHistoryBridge } from '@acp-switch/core/bridge'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

const [command, ...args] = process.argv.slice(2)
if (!command) throw new Error('Usage: node probe.mjs <executable> [args...]')
const dir = mkdtempSync(join(tmpdir(), 'acp-probe-'))
const source = new MemoryJournal()
try {
  const created = await probe()
  if (created.load) await probe(created.sessionId)
} catch (error) {
  console.error({ command, code: error.code, message: error.message })
  process.exitCode = 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}

async function probe(previous) {
  const history = await openHistoryBridge(source, () => true)
  const child = spawn(command, args, {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      XDG_CONFIG_HOME: dir,
      XDG_DATA_HOME: dir,
      XDG_STATE_HOME: dir,
      XDG_CACHE_HOME: dir,
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000)
  try {
    await once(child, 'spawn')
    const conn = client({ name: 'acp-history-probe' })
      .onNotification('session/update', () => {})
      .onRequest('session/request_permission', () => ({
        outcome: { outcome: 'cancelled' },
      }))
      .connect(
        ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
      )
    const { agentInfo, agentCapabilities: caps } = await conn.agent.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      },
    )
    const instance = agentInfo?.name ?? 'agent'
    const load = caps?.loadSession === true
    console.log({
      instance,
      version: agentInfo?.version,
      load,
      resume: !!caps?.sessionCapabilities?.resume,
    })
    const options = { cwd: dir, mcpServers: [history.server] }
    let sessionId = previous
    if (previous)
      await conn.agent.request('session/load', { ...options, sessionId })
    else
      sessionId = (await conn.agent.request('session/new', options)).sessionId
    const target = { instance, sessionId }
    history.bind(target)
    console.log({
      operation: previous ? 'load' : 'new',
      sessionReady: true,
      historyDiscovered: history.revisionFor(target, source) !== undefined,
    })
    return { sessionId, load }
  } finally {
    clearTimeout(timer)
    await history.close()
    if (child.pid && child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit')
      child.kill()
      const force = setTimeout(() => child.kill('SIGKILL'), 3000)
      try {
        await exited
      } finally {
        clearTimeout(force)
      }
    }
  }
}
