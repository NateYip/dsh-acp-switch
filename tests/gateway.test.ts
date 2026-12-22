import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture } from './fixture.js'
import { gateway } from '../src/infrastructure/gateway.js'

test('gateway checks network configuration, scopes existing workspaces and enforces turn lock', async (t) => {
  const { s, id, cwd } = await fixture(t)
  assert.throws(() => gateway(s, { EKO_GATEWAY_HOST: '0.0.0.0' }), /TOKEN/)
  assert.equal(gateway(s, { EKO_GATEWAY_ENABLED: 'false' }), undefined)
  const server = gateway(s, {
    EKO_GATEWAY_PORT: '0',
    EKO_GATEWAY_TOKEN: 'fixture',
  })
  assert(server)
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const root = 'http://127.0.0.1:' + address.port
  const headers = {
    authorization: 'Bearer fixture',
    'Content-Type': 'application/json',
  }
  const query = (query: string, workspacePath = cwd) =>
    fetch(root + '/v1/query', {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, workspacePath }),
    })
  assert.equal((await fetch(root + '/health')).status, 200)
  assert.equal((await fetch(root + '/v1/workspaces')).status, 401)
  assert.equal(
    (
      await fetch(root + '/v1/workspaces', {
        headers: { ...headers, origin: 'http://example.org' },
      })
    ).status,
    403,
  )
  assert.deepEqual(
    (await (await fetch(root + '/v1/workspaces', { headers })).json())
      .workspaces,
    [cwd],
  )
  assert.equal((await query('test', '/unknown')).status, 404)
  const data = await (await query('first')).json()
  assert.equal(data.answer, 'Echo first')
  assert.equal(data.conversationId, id)
  const event = s.db.events(id)[0]
  assert(event.sessionUpdate === 'user')
  assert.equal(event.requestId, data.requestId)
  const pending = s.prompt(id, { text: 'wait' })
  assert.equal((await query('other')).status, 409)
  await s.call('cancel', { id })
  await pending
})
