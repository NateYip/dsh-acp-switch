import type { McpServerStdio } from '@agentclientprotocol/sdk'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmdirSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { targetKey, type AcpTarget } from './acp.js'
import { History, HistoryError } from './history.js'
import type { HistorySource } from './index.js'
import { historyServer } from './mcp.js'

/** One host-owned MCP server per local ACP session. Never share across targets.
 * Only discovery is allowed before the host binds the session/new result.
 */
export async function openHistoryBridge(
  source: HistorySource,
  authorized: () => boolean,
  options: {
    node?: string
    relay?: string
    /** Optional per-request gate, e.g. only while a host turn is running. */
    active?: () => boolean
  } = {},
) {
  let closed = false
  let revoked = false
  let bound: string | undefined
  let discovered = false
  let socket: Socket | undefined
  function allowed() {
    if (closed || revoked) return false
    if (authorized() !== true) revoked = true
    return !revoked
  }
  if (!allowed()) throw new Error('History access denied')
  let history: History | undefined
  function current() {
    if (!history || (options.active && !options.active()))
      throw new HistoryError('HISTORY_INACTIVE')
    return history
  }
  const mcp = historyServer({
    list: (page) => current().list(page),
    search: (query, page) => current().search(query, page),
    read: (selection) => current().read(selection),
  })
  mcp.server.use('tools/list', async (request, ctx, next) => {
    const result = await next(request, ctx)
    discovered =
      Array.isArray(result.tools) &&
      result.tools.some((tool) => tool.name === 'acp_history_read')
    return result
  })

  const relay =
    options.relay ?? fileURLToPath(new URL('./relay.js', import.meta.url))
  const dir =
    process.platform === 'win32'
      ? undefined
      : mkdtempSync(join(tmpdir(), 'acp-'))
  const endpoint = dir
    ? join(dir, 'history.sock')
    : `\\\\.\\pipe\\acp-${randomUUID()}`
  const listener = createServer((client) => {
    if (closed || socket) {
      client.destroy()
      return
    }
    socket = client
    listener.close()
    client.on('error', () => client.destroy())
    client.on('close', () => {
      discovered = false
    })
    void mcp
      .connect(new StdioServerTransport(client, client))
      .catch(() => client.destroy())
  })
  async function close() {
    if (closed) return
    closed = true
    if (listener.listening) listener.close()
    socket?.destroy()
    try {
      await mcp.close()
    } finally {
      if (dir) rmdirSync(dir)
    }
  }
  try {
    // Node may silently truncate Unix socket paths.
    if (dir && Buffer.byteLength(endpoint) >= 104)
      throw new Error('Temporary directory too long for history socket')
    listener.listen(endpoint)
    await once(listener, 'listening')
  } catch (error) {
    await close()
    throw error
  }

  const server: McpServerStdio = {
    name: 'acp-history',
    command: options.node ?? process.execPath,
    args: [relay, endpoint],
    env: [],
  }
  return {
    server,
    bind(target: AcpTarget) {
      if (bound) throw new Error('History already bound')
      const key = targetKey(target)
      history = new History(source, allowed)
      bound = key
    },
    revisionFor(target: AcpTarget, journal: HistorySource) {
      if (journal !== source || targetKey(target) !== bound)
        throw new Error('History access denied')
      // Publish new entries only when the host starts another authorized turn.
      const next = new History(source, allowed)
      if (!history || next.revision < history.revision) {
        revoked = true
        throw new Error('History source changed')
      }
      history = next
      if (!discovered || !socket?.writable || !socket.readable) return undefined
      return next.revision
    },
    close,
  }
}
