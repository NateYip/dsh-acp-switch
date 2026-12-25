import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import { Conversation } from '@acp-switch/core'
import { prompt } from '@acp-switch/core/acp'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

async function connect(t, conversation, instance) {
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('./agent.mjs', import.meta.url)),
  ])
  t.after(() => child.kill())
  let observe
  let received
  const conn = client({ name: 'standalone' })
    .onNotification('session/update', ({ params }) => {
      observe?.(params)
      // The fixture reports exactly what crossed the wire, not the prepared plan.
      if (params.update.sessionUpdate === 'tool_call')
        received = params.update.rawInput
    })
    .connect(
      ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
    )
  await conn.agent.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
  })
  const { sessionId } = await conn.agent.request('session/new', {
    cwd: process.cwd(),
    mcpServers: [],
  })
  return async (text) => {
    received = undefined
    await prompt(conversation, {
      target: { instance, sessionId },
      text,
      async send(request, record) {
        observe = record
        try {
          return await conn.agent.request('session/prompt', request)
        } finally {
          observe = undefined
        }
      },
    })
    assert.equal(received.at(-1).text, text)
    return received
      .slice(0, -1)
      .map((b) => b.text)
      .join('')
  }
}

test(
  'standalone ACP A → B → C → A over stdio',
  { timeout: 15000 },
  async (t) => {
    const conversation = new Conversation()
    const [a, b, c] = await Promise.all(
      ['A', 'B', 'C'].map((id) => connect(t, conversation, id)),
    )
    assert.equal(await a('first'), '')
    assert.equal(await a('second'), '')
    const toB = await b('third')
    assert.match(toB, /reply: first[\s\S]*reply: second/)
    assert.match(toB, /"status":"completed"/)
    assert.doesNotMatch(toB, /third/)
    assert.match(await c('fourth'), /reply: first[\s\S]*reply: third/)
    const back = await a('fifth')
    assert.match(back, /reply: third[\s\S]*reply: fourth/)
    assert.doesNotMatch(back, /first|second|fifth/)
    assert.equal(back.match(/\[Context Handoff\]/g).length, 1)
  },
)
