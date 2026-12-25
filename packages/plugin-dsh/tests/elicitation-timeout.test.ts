import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './fixture.js'

// A shared ACP peer that deliberately omits sessionId from its form requests.
const peer = `
const send = msg => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }))
let next = 0
const turns = new Map()
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, params, id, result } = JSON.parse(line)
  if (method === 'initialize')
    send({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: {} } })
  if (method === 'session/new') send({ id, result: { sessionId: String(++next) } })
  if (method === 'session/prompt') {
    turns.set(params.sessionId, id)
    if (params.prompt[0].text !== 'silent') send({
      method: 'elicitation/create', id: params.sessionId,
      params: { requestId: id, mode: 'form', message: 'Continue?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } }
    })
  }
  if (method === 'session/cancel')
    send({ id: turns.get(params.sessionId), result: { stopReason: 'cancelled' } })
  if (!method && result)
    send({ id: turns.get(id), result: { stopReason: result.action === 'cancel' ? 'cancelled' : 'end_turn' } })
})`

test('sessionless form pauses only its original prompt on a shared link', async (t) => {
  const { s, call, row, question } = await fixture(t, { args: ['-e', peer] })
  const other = await call('new')
  const pending = s.prompt(row.id, { text: 'form' }, false, 200)
  const q = await question()
  assert.equal(q.params.sessionId, row.sid)

  // Two live turns must still route forms by the peer's request ID.
  const second = s.prompt(other.id, { text: 'form' }, false, 500)
  const otherForm = await waitForForm()
  await call('answer', { request: otherForm.id, action: 'cancel' })
  assert.equal((await second).stopReason, 'cancelled')
  async function waitForForm() {
    for (let i = 0; i < 40; i++) {
      const state = await call('state', { id: other.id })
      const item = state.questions.find(
        (item) => item.params.sessionId === other.sid,
      )
      if (item) return item
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw Error('Missing second form')
  }
  await assert.rejects(
    s.prompt(other.id, { text: 'silent' }, false, 350),
    /超时/,
  )
  assert.equal((await question()).id, q.id)
  await call('answer', {
    request: q.id,
    action: 'accept',
    content: { name: 'ok' },
  })
  assert.equal((await pending).stopReason, 'end_turn')
})
