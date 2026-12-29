import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './fixture.js'

// An independent peer observes the envelopes after SDK serialization.
const peer = `
const send = msg => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }))
const replies = []
let prompt, sessionId = 'wire'
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, params, id, error, result } = JSON.parse(line)
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {
      sessionCapabilities: { list: null, options: null, delete: null, title: null,
        resume: null, close: null }, auth: { status: null, logout: null }
    } } })
  } else if (method === 'session/new') {
    send({ id, result: { sessionId } })
  } else if (method === 'session/prompt') {
    prompt = id
    send({ method: '_example/unknown_notice', params: {} })
    send({ method: '_example/unknown_request', id: 'unknown', params: {} })
    send({ method: 'session/request_permission', id: 'approval', params: {
      sessionId, toolCall: { toolCallId: 'tool' },
      options: [{ kind: 'allow_once', optionId: 'allow', name: 'Allow' }]
    } })
    send({ method: '$/cancel_request', params: { requestId: 'approval' } })
  } else {
    replies.push({ id, error, result, method })
    if (replies.some(r => r.id === 'approval') && replies.some(r => r.id === 'unknown')) {
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(replies) }
      } } })
      send({ id: prompt, result: { stopReason: 'end_turn' } })
    }
  }
})`

test(
  'null capabilities suppress optional methods; SDK replies once per request and ignores unknown notifications',
  { timeout: 10000 },
  async (t) => {
    const { call, row, s, a, cwd } = await fixture(t, { args: ['-e', peer] })
    const link = s.link(a.id, cwd)
    const requests = t.mock.method(link, 'request')
    await link.refreshAuth()
    for (const method of ['options', 'list', 'logout', 'delete'] as const)
      await assert.rejects(call(method, { sid: 'remote' }))
    for (const mode of ['load', 'resume'] as const)
      await assert.rejects(call('open', { sid: 'remote', mode }))
    await assert.rejects(call('rename', { sid: 'remote', title: 'Test' }))
    assert.equal(requests.mock.callCount(), 0)
    const { answer } = await s.prompt(
      row.id,
      { text: '你好\nACP' },
      false,
      3000,
    )
    const replies = JSON.parse(answer)
    assert.equal(replies.length, 2)
    const byId = Object.fromEntries(
      replies.map((r: { id: string }) => [r.id, r]),
    )
    assert.equal(byId.unknown.error.code, -32601)
    const approval = byId.approval
    if (approval.error) assert.equal(approval.error.code, -32800)
    else assert.deepEqual(approval.result.outcome, { outcome: 'cancelled' })
    assert.equal(link.questions.pending.size, 0)
    await call('close', { id: row.id })
    assert.deepEqual(
      requests.mock.calls.map((c) => c.arguments[0]),
      ['session/prompt'],
    )
  },
)
