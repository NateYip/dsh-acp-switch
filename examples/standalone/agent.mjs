// Minimal stdio fixture, using the same SDK as the plugin's tests/agent.ts.
import { agent, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { Readable, Writable } from 'node:stream'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

let history
async function lookup(name, args) {
  const result = await history.callTool({
    name: `acp_history_${name}`,
    arguments: args,
  })
  if (result.isError) throw new Error('History lookup failed')
  return JSON.parse(result.content[0].text)
}

async function readDetail(id) {
  let offset = 0
  let text = ''
  do {
    const page = await lookup('read', { id, field: 'detail', offset })
    text += page.text
    offset = page.next
  } while (offset !== undefined)
  return text
}

agent({ name: 'handoff-fixture' })
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
  // Intentionally identical across processes: session IDs are not global.
  .onRequest('session/new', async ({ params: { mcpServers } }) => {
    const [server] = mcpServers
    if (!server) return { sessionId: 'local' }
    history = new Client({ name: 'fixture', version: '1.0.0' })
    await history.connect(
      new StdioClientTransport({ command: server.command, args: server.args }),
    )
    const { tools } = await history.listTools()
    if (!tools.some((tool) => tool.name === 'acp_history_read'))
      throw new Error('Missing read tool')
    return { sessionId: 'local' }
  })
  .onRequest(
    'session/prompt',
    async ({ client, params: { sessionId, prompt } }) => {
      const emit = (update) =>
        client.notify('session/update', { sessionId, update })
      await emit({
        sessionUpdate: 'tool_call',
        toolCallId: '1',
        title: 'inspect',
        rawInput: prompt,
      })
      const failed = prompt.at(-1).text === 'run build'
      await emit({
        sessionUpdate: 'tool_call_update',
        toolCallId: '1',
        status: failed ? 'failed' : 'completed',
        rawOutput: failed
          ? '日志📝'.repeat(8000) + 'BUILD_FAILED' + 'end'.repeat(10000)
          : 'test output',
        ...(failed
          ? {
              content: [
                {
                  type: 'diff',
                  path: '/example.ts',
                  oldText: 'old\n',
                  newText: 'new\n',
                },
              ],
            }
          : {}),
      })
      const reference = prompt[0].text.match(
        /\[acp_history_read id=(\d+) field=detail\]/,
      )
      if (history && reference) {
        const id = Number(reference[1])
        const { items } = await lookup('search', { query: 'BUILD_FAILED' })
        if (!items.some((item) => item.id === id))
          throw new Error('Search and handoff disagree')
        const detail = await readDetail(id)
        await emit({
          sessionUpdate: 'tool_call',
          toolCallId: '2',
          name: 'acp_history_read',
          title: 'read history',
        })
        await emit({
          sessionUpdate: 'tool_call_update',
          toolCallId: '2',
          status: 'completed',
          rawOutput: detail,
        })
      }
      for (const text of ['reply: ', prompt.at(-1).text]) {
        await emit({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
        })
      }
      return { stopReason: 'end_turn' }
    },
  )
  .connect(
    ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
  )
