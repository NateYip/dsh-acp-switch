import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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
    const interrupted = history.outstanding()
    await assert.rejects(turn(history, 'B', 'blocked'), /Unresolved delivery/)
    history.reconcile(interrupted.id, { delivered: false })
    await assert.rejects(
      history.run('B', async () => {
        throw new Error('failed')
      }),
      /failed/,
    )
    assert.throws(
      () => history.reconcile(interrupted.id, { delivered: false }),
      /Stale/,
    )
    history.reconcile(history.outstanding().id, { delivered: false })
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
  assert.throws(
    () => journal.reserve({ target: 'B', revision: 0, id: 'old' }),
    /Stale/,
  )
})

test('SQLite reserves before I/O and keeps uncertain delivery across restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-reserve-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'journal.db')
  const db = new DatabaseSync(path)
  const current = new Conversation(new SqliteJournal(db, 'room'))
  const second = new DatabaseSync(path)
  const other = new Conversation(new SqliteJournal(second, 'room'))
  await assert.rejects(
    current.run('worker', async () => {
      await assert.rejects(
        other.run('other', async () => assert.fail('must not send')),
        /Unresolved/,
      )
      assert.throws(
        () => current.reconcile(current.outstanding().id, { delivered: false }),
        /active turn/,
      )
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import assert from 'node:assert/strict'
      import { DatabaseSync } from 'node:sqlite'
      import { Conversation } from '@acp-switch/core'
      import { SqliteJournal } from '@acp-switch/core/sqlite'
      const db = new DatabaseSync(process.argv[1])
      const open = scope => new Conversation(new SqliteJournal(db, scope))
      await assert.rejects(open('room').run('B', async () => assert.fail()), /Unresolved/)
      await open('unrelated').run('C', async () => ({ delivered: [] }))
      db.close()
    `,
          path,
        ],
        { cwd: new URL('../', import.meta.url), stdio: 'pipe', timeout: 5000 },
      )
      throw new Error('disconnected')
    }),
    /disconnected/,
  )
  const outstanding = current.outstanding()
  db.close()
  second.close()
  const reopened = new DatabaseSync(path)
  t.after(() => reopened.close())
  const restored = new Conversation(new SqliteJournal(reopened, 'room'))
  assert.deepEqual(restored.outstanding(), outstanding)
  await assert.rejects(
    restored.run('worker', async () => assert.fail('must not retry')),
    /Unresolved/,
  )
  restored.reconcile(outstanding.id, {
    delivered: true,
    entries: [{ speaker: 'User', text: 'verified from replay' }],
  })
  assert.throws(
    () => restored.reconcile(outstanding.id, { delivered: false }),
    /Stale/,
  )
  await restored.run('worker', async (prefix) => {
    assert.equal(prefix, undefined)
    return { delivered: [] }
  })
  assert.match(
    (await turn(restored, 'B', 'next')).prefix,
    /verified from replay/,
  )
})

test('reused agent session IDs, private details and recursive history calls', async () => {
  const history = new Conversation()
  let late
  async function send(request, observe) {
    late = observe
    observe({
      sessionId: 'local',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'read',
        title: 'history',
        name: 'mcp__acp__acp_history_read',
      },
    })
    observe({
      sessionId: 'local',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'read',
        rawOutput: 'recursive',
      },
    })
    return { stopReason: 'end_turn', count: request.prompt.length }
  }
  const options = {
    target: { instance: 'A', sessionId: 'local' },
    text: 'original',
    send,
    shareToolDetails: (u) => u.rawOutput,
  }
  await prompt(history, options)
  late({
    sessionId: 'local',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'late',
      title: 'wrong turn',
    },
  })
  assert.equal(history.read().entries.length, 1)
  assert.equal((await prompt(history, options)).count, 1)
  assert.equal(
    (
      await prompt(history, {
        ...options,
        target: { ...options.target, generation: '2' },
      })
    ).count,
    2,
  )
})

test('a failed SQLite commit rolls back both entries and acknowledgement', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const conversation = new Conversation(new SqliteJournal(db, 'room'))
  db.exec(`CREATE TRIGGER reject_ack BEFORE INSERT ON acp_handoff_positions
    BEGIN SELECT RAISE(ABORT, 'commit failed'); END`)
  await assert.rejects(turn(conversation, 'A', 'original'), /commit failed/)
  assert.deepEqual(conversation.read().entries, [])
  const pending = conversation.outstanding()
  db.exec('DROP TRIGGER reject_ack')
  await assert.rejects(turn(conversation, 'B', 'blocked'), /Unresolved/)
  conversation.reconcile(pending.id, {
    delivered: true,
    entries: [{ speaker: 'User', text: 'original' }],
  })
  assert.match((await turn(conversation, 'B', 'next')).prefix, /original/)
})
