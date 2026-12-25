import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Conversation, MemoryJournal } from '@acp-switch/core'
import { prompt, reconcileReplay } from '@acp-switch/core/acp'
import { SqliteJournal } from '@acp-switch/core/sqlite'

const target = { instance: 'A', sessionId: 'local', generation: 'first' }
const chunk = (messageId, text, sessionUpdate = 'user_message_chunk') => ({
  sessionId: 'local',
  update: { sessionUpdate, messageId, content: { type: 'text', text } },
})

for (const storage of ['memory', 'sqlite']) {
  test(`${storage}: require trusted completion and exact final replay, never match by text`, async (t) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const journal =
      storage === 'memory' ? new MemoryJournal() : new SqliteJournal(db, 'room')
    const conversation = new Conversation(journal)
    let receipt
    const text = '重复📝'
    await assert.rejects(
      prompt(conversation, {
        target,
        text,
        async send(request, observe, deliveryId) {
          assert.equal(request._meta, undefined)
          receipt = {
            deliveryId,
            messageId: 'new',
            stopReason: 'end_turn',
            complete: true,
          }
          throw new Error('disconnected')
        },
      }),
      /disconnected/,
    )
    const updates = [
      chunk('old', text),
      chunk('old-reply', 'previous', 'agent_message_chunk'),
      chunk('new', '重复'),
      chunk('new', '📝'),
      chunk('private', 'thought', 'agent_thought_chunk'),
      { sessionId: 'other', update: chunk('new', 'other').update },
      {
        sessionId: 'local',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: '1',
          rawOutput: 'authorized',
        },
      },
      chunk('reply', 'answer', 'agent_message_chunk'),
    ]
    const restore = (opts) =>
      reconcileReplay(conversation, {
        target,
        updates,
        receipt,
        shareToolDetails: (u) => u.rawOutput,
        ...opts,
      })
    for (const changes of [
      { generation: 'new' },
      { instance: 'B' },
      { sessionId: 'new' },
    ])
      assert.equal(
        restore({ target: { ...target, ...changes } }),
        'wrong-target',
      )
    for (const changes of [
      { deliveryId: 'stale' },
      { messageId: '' },
      { messageId: 'missing' },
      { stopReason: 'cancelled' },
      { complete: false },
    ])
      assert.equal(
        restore({ receipt: { ...receipt, ...changes } }),
        'unconfirmed',
      )
    assert.equal(restore({ receipt: undefined }), 'unconfirmed')
    assert.equal(
      restore({ receipt: { ...receipt, messageId: 'old' } }),
      'ambiguous',
    )
    assert.equal(restore({ updates: [...updates, ...updates] }), 'ambiguous')
    assert.equal(
      restore({ updates: [chunk('new', 'different')] }),
      'input-mismatch',
    )
    assert.equal(conversation.outstanding().id, receipt.deliveryId)
    assert.equal(journal.revision(), 0)
    assert.equal(restore(), 'recovered')
    assert.equal(restore(), 'no-pending')
    assert.deepEqual(conversation.read().entries, [
      { speaker: 'User', text },
      { speaker: 'Tool (A)', text: '{"toolCallId":"1"}', detail: 'authorized' },
      { speaker: 'Assistant (A)', text: 'answer' },
    ])
  })
}
