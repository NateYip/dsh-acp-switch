import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Conversation, MemoryJournal } from '@acp-switch/core'
import { prompt } from '@acp-switch/core/acp'
import { SqliteJournal } from '@acp-switch/core/sqlite'

function turn(conversation, instance, text, stopReason = 'end_turn') {
  return prompt(conversation, {
    target: { instance, sessionId: 'same' },
    text,
    shareToolDetails: (update) => update.rawOutput,
    async send(request, observe) {
      const emit = (
        value,
        sessionId = 'same',
        sessionUpdate = 'agent_message_chunk',
      ) =>
        observe({
          sessionId,
          update: { sessionUpdate, content: { type: 'text', text: value } },
        })
      emit('private', 'other')
      emit('private', 'same', 'agent_thought_chunk')
      emit('before ')
      emit('tool')
      observe({
        sessionId: 'same',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: '1',
          rawOutput: 'result',
        },
      })
      emit('after')
      assert.equal(request.prompt.at(-1).text, text)
      return {
        stopReason,
        prefix: request.prompt.length > 1 ? request.prompt[0].text : '',
      }
    },
  })
}

for (const storage of ['memory', 'sqlite']) {
  test(`${storage}: complete text, ordered tools, pages, cancellation and retry`, async (t) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const history = new Conversation(
      storage === 'memory' ? new MemoryJournal() : new SqliteJournal(db, 'one'),
    )
    const long = '  start\r\n' + '测试📝'.repeat(10000) + 'end  '
    await turn(history, 'A', long)
    for (let n = 0; n < 45; n++)
      assert.equal((await turn(history, 'A', 'again')).prefix, '')
    const cancelled = await turn(history, 'B', 'cancel', 'cancelled')
    assert.ok(cancelled.prefix.includes(long))
    assert.equal(cancelled.prefix.match(/again/g).length, 45)
    assert.match(cancelled.prefix, /before tool[\s\S]*result[\s\S]*after/)
    assert.doesNotMatch(cancelled.prefix, /private|truncated|omitted/)
    await assert.rejects(
      history.run('B', async () => {
        throw new Error('failed')
      }),
      /failed/,
    )
    const retry = await turn(history, 'B', 'retry')
    assert.equal(retry.prefix, cancelled.prefix)
    const back = await turn(history, 'A', 'next')
    assert.match(back.prefix, /retry/)
    assert.doesNotMatch(back.prefix, /cancel|again|start/)
    const entries = []
    let cursor = 0
    do {
      const page = history.read(cursor, 13)
      entries.push(...page.entries)
      cursor = page.next
    } while (cursor !== undefined)
    assert.equal(entries.length, 48 * 4)
    assert.equal(entries[0].text, long)
    assert.equal(entries.at(-1).text, 'after')
  })
}

test('scoped SQLite logs and target positions survive closing the database', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-handoff-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.db')
  const db = new DatabaseSync(path)
  const a = new Conversation(new SqliteJournal(db, 'first'))
  await turn(a, 'A', 'old')
  await turn(a, 'B', 'new')
  db.close()
  const reopened = new DatabaseSync(path)
  t.after(() => reopened.close())
  const resumed = new Conversation(new SqliteJournal(reopened, 'first'))
  const { prefix } = await turn(resumed, 'A', 'resume')
  assert.match(prefix, /new/)
  assert.doesNotMatch(prefix, /old/)
  assert.deepEqual(
    new Conversation(new SqliteJournal(reopened, 'second')).read().entries,
    [],
  )
})

test('rejects racing turns and stale writes', async () => {
  const journal = new MemoryJournal()
  const conversation = new Conversation(journal)
  await conversation.run('A', async () => {
    await assert.rejects(turn(conversation, 'B', 'concurrent'), /active turn/)
    return { delivered: [{ speaker: 'User', text: 'once' }] }
  })
  assert.throws(() => journal.commit('B', 0, []), /Stale/)
})
