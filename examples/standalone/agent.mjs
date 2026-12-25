// Minimal stdio fixture, using the same SDK as the plugin's tests/agent.ts.
import { agent, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { Readable, Writable } from 'node:stream'

agent({ name: 'handoff-fixture' })
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
  // Intentionally identical across processes: session IDs are not global.
  .onRequest('session/new', () => ({ sessionId: 'local' }))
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
      await emit({
        sessionUpdate: 'tool_call_update',
        toolCallId: '1',
        status: 'completed',
        rawOutput: 'test output',
      })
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
