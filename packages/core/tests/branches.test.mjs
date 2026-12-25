import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Conversation, MemoryJournal } from '@acp-switch/core'
import { prompt, appendLateActivity, HandoffError } from '@acp-switch/core/acp'
import { History } from '@acp-switch/core/history'
import { SqliteJournal } from '@acp-switch/core/sqlite'

const a = { instance: 'one', sessionId: 'local', label: 'same' }
const b = { ...a, instance: 'two' }

function turn(conversation, target, text, during) {
  return prompt(conversation, {
    target,
    text,
    async send({ prompt }, record, id) {
      const prefix = prompt.length === 2 ? prompt[0].text : ''
      during?.(prefix)
      record({
        sessionId: target.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `reply ${text}` },
        },
      })
      return { stopReason: 'end_turn', prefix, id }
    },
  })
}

for (const storage of ['memory', 'sqlite']) {
  function setup(t) {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const open = (scope) => new Conversation(new SqliteJournal(db, scope))
    return {
      open,
      conversation:
        storage === 'memory'
          ? new Conversation(new MemoryJournal())
          : open('root'),
    }
  }
  test(`${storage}: fork only at committed cuts; rollback invalidates previous grants`, async (t) => {
    const { conversation, open } = setup(t)
    await turn(conversation, a, 'kept')
    const point = JSON.parse(JSON.stringify(conversation.branchPoint()))
    await turn(conversation, b, 'removed', () => {
      assert.throws(() => conversation.branch(point, 'rollback'), /Unresolved/)
    })
    const history = new History(conversation.source, () => true)
    for (const wrong of [
      { revision: 1 },
      { revision: 9 },
      { version: 2 },
      { scope: 'other' },
    ])
      assert.throws(
        () => conversation.branch({ ...point, ...wrong }, 'fork'),
        /Invalid/,
      )
    const fork = conversation.branch(point, 'fork')
    const { prefix } = await turn(fork, a, 'fork only')
    assert.match(prefix, /kept/)
    assert.doesNotMatch(prefix, /removed/)
    assert.equal(history.search('removed').items.length, 2)
    const next = conversation.branch(point, 'rollback')
    assert.throws(() => history.read({ id: 3 }), /Retired/)
    await assert.rejects(turn(conversation, a, 'blocked'), /Retired/)
    assert.notEqual(next.branchPoint().scope, point.scope)
    assert.throws(() => next.branch(point, 'fork'), /Invalid/)
    const resumed = storage === 'sqlite' ? open(next.branchPoint().scope) : next
    assert.deepEqual(
      resumed.read().entries.map((e) => e.text),
      ['kept', 'reply kept'],
    )
    assert.equal(fork.read().entries.at(-1).text, 'reply fork only')
    if (storage === 'sqlite') {
      assert.throws(() => open('root').read(), /Retired/)
      assert.equal(
        open('root').source.replacementScope(),
        next.branchPoint().scope,
      )
    }
  })

  test(`${storage}: same names, rename, late output during another turn and original ID isolation`, async (t) => {
    const { conversation, open } = setup(t)
    const { id } = await turn(conversation, a, 'early')
    const renamed = { ...a, label: 'renamed' }
    assert.equal((await turn(conversation, renamed, 'more')).prefix, '')
    const late = {
      target: a,
      deliveryId: id,
      eventId: 'event-1',
      updates: [
        {
          sessionId: 'local',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: '1',
            status: 'completed',
            rawOutput: 'late output',
          },
        },
      ],
      shareToolDetails: (u) => u.rawOutput,
    }
    const writer = storage === 'sqlite' ? open('root') : conversation
    await turn(conversation, b, 'other', (prefix) => {
      assert.match(prefix, /Assistant \(same\)[\s\S]*Assistant \(renamed\)/)
      assert.doesNotMatch(prefix, /late output/)
      assert.equal(appendLateActivity(writer, late), true)
    })
    assert.equal(appendLateActivity(conversation, late), false)
    assert.throws(
      () => appendLateActivity(writer, { ...late, target: b }),
      /Unverified/,
    )
    assert.throws(
      () =>
        appendLateActivity(writer, {
          ...late,
          target: { ...a, generation: 'new' },
        }),
      /Unverified/,
    )
    const back = await turn(conversation, b, 'again')
    assert.match(back.prefix, /late output/)
    assert.doesNotMatch(back.prefix, /early|other/)
    assert.equal((await turn(conversation, b, 'last')).prefix, '')
    assert.doesNotMatch(
      (await turn(conversation, a, 'check')).prefix,
      /late output/,
    )
    const fork = conversation.branch(conversation.branchPoint(), 'fork')
    assert.throws(() => appendLateActivity(fork, late), /Unverified/)
  })
}

test('preflight and remote failures never truncate, skip or automatically resend', async () => {
  const conversation = new Conversation()
  const detail = '日志📝'.repeat(30000)
  await conversation.run('A', async () => ({
    delivered: [{ speaker: 'Tool', text: 'failed', detail }],
  }))
  let calls = 0
  const options = {
    target: b,
    text: 'next',
    async send(req) {
      calls++
      assert.ok(req.prompt[0].text.includes(detail))
      throw new Error('remote size limit')
    },
  }
  await assert.rejects(
    prompt(conversation, { ...options, accepts: () => false }),
    (error) =>
      error instanceof HandoffError &&
      error.state === 'not-sent' &&
      error.actions.includes('switch-target'),
  )
  assert.equal(calls, 0)
  assert.equal(conversation.outstanding(), undefined)
  await assert.rejects(
    prompt(conversation, options),
    (error) =>
      error instanceof HandoffError &&
      error.state === 'uncertain' &&
      error.deliveryId === conversation.outstanding().id &&
      error.cause.message === 'remote size limit',
  )
  await assert.rejects(prompt(conversation, options), /Unresolved/)
  assert.equal(calls, 1)
  conversation.reconcile(conversation.outstanding().id, { delivered: false })
  for (const stopReason of ['refusal', 'max_tokens', 'max_turn_requests']) {
    await assert.rejects(
      prompt(conversation, {
        ...options,
        async send() {
          return { stopReason }
        },
      }),
      (error) =>
        error instanceof HandoffError && error.cause.stopReason === stopReason,
    )
    conversation.reconcile(conversation.outstanding().id, { delivered: false })
  }
  assert.ok((await turn(conversation, b, 'retry')).prefix.includes(detail))
})
