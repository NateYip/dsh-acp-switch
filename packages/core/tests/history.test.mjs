import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Conversation, MemoryJournal } from '@acp-switch/core'
import { prompt } from '@acp-switch/core/acp'
import { History, historyErrorText } from '@acp-switch/core/history'
import { SqliteJournal } from '@acp-switch/core/sqlite'

test('disabled details are hidden even when retained, and unknown errors stay private', () => {
  const source = {
    detailsEnabled: false,
    revision: () => 1,
    read: () => [
      { speaker: 'Tool', text: 'completed', detail: 'hidden output' },
    ],
  }
  const history = new History(source, () => true)
  assert.equal(history.list().items[0].hasDetail, false)
  assert.equal(history.search('hidden output').items.length, 0)
  assert.equal(history.read({ id: 1 }).text, 'completed')
  assert.throws(
    () => history.read({ id: 1, field: 'detail' }),
    /DETAIL_SHARING_DISABLED/,
  )
  assert.throws(() => history.read({ id: 2 }), /INVALID_HISTORY_RANGE/)
  assert.doesNotMatch(
    historyErrorText(new Error('private/path.sqlite')),
    /private|sqlite/,
  )
})

for (const storage of ['memory', 'sqlite']) {
  test(`${storage}: fixed snapshot, searchable detail, lossless pages and revocation`, async (t) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const source =
      storage === 'memory' ? new MemoryJournal() : new SqliteJournal(db, 'room')
    const conversation = new Conversation(source)
    const detail = '📝原文\r\n'.repeat(5000) + 'needle\n- old\n+ new\n'
    const append = (entries) =>
      conversation.run('A', async () => ({ delivered: entries }))
    await append([
      { speaker: 'User', text: 'needle' },
      ...Array.from({ length: 40 }, () => ({ speaker: 'A', text: 'same' })),
      { speaker: 'Tool', text: 'failed', detail },
    ])
    let allowed = true
    const history = new History(source, () => allowed)
    const first = history.list({ limit: 40 })
    await append([{ speaker: 'Tool', text: 'needle', detail: 'new detail' }])
    const last = history.list({ after: first.next })
    assert.deepEqual(
      last.items.map((item) => item.id),
      [41, 42],
    )
    assert.equal(last.next, undefined)
    const hits = history.search('needle', { limit: 1 })
    const [hit] = history.search('needle', { after: hits.next }).items
    assert.equal(hit.id, 42)
    assert.equal(
      history.read({ id: hit.id, ...hit.match, limit: 6 }).text,
      'needle',
    )
    const read = (args) => history.read({ id: 42, field: 'detail', ...args })
    assert.equal(read({ limit: 1 }).text, '📝')
    let offset = 0
    let full = ''
    do {
      const page = read({ offset, limit: 1025 })
      full += page.text
      assert.ok(page.text.isWellFormed())
      offset = page.next
    } while (offset !== undefined)
    assert.equal(full, detail)
    for (const bad of [
      { id: 0 },
      { id: 43 },
      { id: 1 },
      { field: 'constructor' },
      { offset: 1 },
      { limit: -1 },
    ])
      assert.throws(() => read(bad))
    await conversation.run(
      'B',
      async (prefix) => {
        assert.match(prefix, /acp_history_read id=42 field=detail/)
        assert.doesNotMatch(prefix, /原文/)
        assert.match(prefix, /new detail/)
        return { delivered: [] }
      },
      { historyRevision: () => first.revision },
    )
    allowed = false
    for (const call of [
      () => history.list(),
      () => history.search('needle'),
      () => read({}),
    ])
      assert.throws(call, /denied/)
  })
}

test('raw ACP payloads are not searchable or sent by default', async () => {
  const source = new MemoryJournal()
  const conversation = new Conversation(source)
  await prompt(conversation, {
    target: { instance: 'A', sessionId: 'a' },
    text: 'request',
    async send(_, record) {
      record({
        sessionId: 'a',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: '1',
          title: 'inspect',
          rawInput: 'secret',
          rawOutput: 'secret',
        },
      })
      return { stopReason: 'end_turn' }
    },
  })
  const history = new History(source, () => true)
  assert.deepEqual(history.search('secret').items, [])
  await conversation.run('B', async (prefix) => {
    assert.match(prefix, /inspect/)
    assert.doesNotMatch(prefix, /secret|acp_history_read/)
    return { delivered: [] }
  })
})
