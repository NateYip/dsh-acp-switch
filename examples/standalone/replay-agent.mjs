// A fixture with durable turn receipts. Plain ACP does not guarantee this evidence.
import { agent, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Readable, Writable } from 'node:stream'

const db = new DatabaseSync(process.argv[2])
db.exec('CREATE TABLE IF NOT EXISTS turns (data TEXT NOT NULL)')

agent({ name: 'replay-fixture' })
  .onRequest('initialize', () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
  }))
  .onRequest('session/new', () => ({ sessionId: 'local' }))
  .onRequest(
    'session/prompt',
    async ({ client, params: { sessionId, prompt, _meta } }) => {
      const messageId = randomUUID()
      const answer = {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: _meta.disconnect ? 'second answer' : 'first answer',
        },
      }
      const receipt = {
        deliveryId: _meta.deliveryId,
        messageId,
        stopReason: 'end_turn',
        complete: true,
      }
      const updates = [
        ...prompt.map((content) => ({
          sessionUpdate: 'user_message_chunk',
          messageId,
          content,
        })),
        answer,
      ]
      db.prepare('INSERT INTO turns VALUES (?)').run(
        JSON.stringify({ receipt, updates }),
      )
      if (_meta.disconnect) process.exit(0)
      await client.notify('session/update', { sessionId, update: answer })
      return { stopReason: 'end_turn' }
    },
  )
  .onRequest('session/load', async ({ client, params: { sessionId } }) => {
    let last
    for (const { data } of db
      .prepare('SELECT data FROM turns ORDER BY rowid')
      .all()) {
      last = JSON.parse(data)
      for (const update of last.updates)
        await client.notify('session/update', { sessionId, update })
    }
    return { _meta: { receipt: last?.receipt } }
  })
  .connect(
    ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
  )
