import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '../src/host/dsh.js'
import { nativeTurn } from '../src/host/native-interactions.js'
import { fakeHost, fixture } from './fixture.js'

const permission = {
  sessionId: 'worker',
  toolCall: { toolCallId: 'native', title: 'Read' },
  options: [
    { optionId: 'yes', name: 'Yes', kind: 'allow_once' as const },
    { optionId: 'no', name: 'No', kind: 'reject_once' as const },
  ],
}
const form = {
  sessionId: 'worker',
  mode: 'form' as const,
  message: 'Name?',
  requestedSchema: {
    type: 'object' as const,
    properties: { name: { type: 'string' as const } },
    required: ['name'],
  },
}

for (const cancel of [false, true]) {
  test(
    `child interactions outlive a ${cancel ? 'cancelled' : 'completed'} native turn`,
    { timeout: 10000 },
    async (t) => {
      const { s, row, cwd, call } = await fixture(t)
      const link = s.link(row.agent, cwd)
      const owner: Agent = {
        id: 'conversation',
        session: { header: { origin: 'root' } },
        status: 'running',
        inbox: { nextTurn: [], nextStep: [] },
        model: { current: () => undefined, select() {} },
      }
      const turn = new AbortController()
      const started = Promise.withResolvers<void>()
      const decision = Promise.withResolvers<'allowed-once'>()
      const childDecision = Promise.withResolvers<'allowed-once'>()
      const childAnswer = Promise.withResolvers<void>()
      const signals: AbortSignal[] = []
      let parentStarted = false
      const ctx = fakeHost({
        agents: new Map([[owner.id, owner]]),
        approval: {
          async request({ toolName, signal }) {
            if (toolName === 'acp:fs/read_text_file')
              return new Promise<'cancelled'>((resolve) => {
                signal?.addEventListener('abort', () => resolve('cancelled'))
              })
            if (!parentStarted) {
              parentStarted = true
              started.resolve()
              return decision.promise
            }
            signals.push(signal!)
            if (signals.length === 1) return childDecision.promise
            return new Promise<'cancelled'>((resolve) => {
              signal?.addEventListener('abort', () => resolve('cancelled'))
            })
          },
        },
        userQuestions: {
          async ask({ signal }) {
            signals.push(signal!)
            await childAnswer.promise
            return { answers: [{ id: 'name', selected: [], custom: 'ok' }] }
          },
        },
      })
      const parent = s.prompt(
        row.id,
        { text: 'native-approval' },
        false,
        0,
        undefined,
        undefined,
        undefined,
        nativeTurn(ctx, owner, turn.signal, () => true, false),
      )
      await Promise.race([started.promise, parent])
      link.update(row.sid, {
        sessionUpdate: 'subagent_update',
        sessionId: 'worker',
        state: { state: 'requires_action' },
      })
      const { questions } = link
      const approval = questions.ask('permission', permission)
      const elicitation = questions.ask('elicitation', form)
      const local = questions.ask('local', {
        sessionId: 'worker',
        method: 'fs/read_text_file',
        path: '/workspace/file',
      })
      assert.deepEqual(questions.items(), [])
      assert.equal(signals.length, 2)

      if (cancel) {
        turn.abort()
        s.cancel(row)
      }
      decision.resolve('allowed-once')
      // Still inside the turn, including the cancellation grace period.
      const late = questions.ask('permission', permission)
      const result = JSON.parse((await parent).answer)
      assert.equal(result.outcome.outcome, cancel ? 'cancelled' : 'selected')
      assert.deepEqual(await local, { action: 'cancel' })
      assert.equal(signals.length, 3)
      assert.ok(signals.every((signal) => !signal.aborted))
      assert.equal(questions.pending.size, 3)
      assert.deepEqual(questions.items(), [])
      childDecision.resolve('allowed-once')
      childAnswer.resolve()
      assert.deepEqual((await approval).outcome, {
        outcome: 'selected',
        optionId: 'yes',
      })
      const reply = await elicitation
      assert.equal(reply.action, 'accept')
      assert.deepEqual(structuredClone(reply.content), { name: 'ok' })

      const after = questions.ask('elicitation', form)
      const [card] = questions.items()
      assert.equal(card?.kind, 'elicitation')
      link.update(row.sid, {
        sessionUpdate: 'subagent_update',
        sessionId: 'worker',
        state: { state: 'idle', stopReason: 'cancelled' },
      })
      assert.equal((await late).outcome.outcome, 'cancelled')
      assert.ok(signals[2].aborted)
      assert.deepEqual(await after, { action: 'cancel' })
      assert.equal(questions.pending.size, 0)
      await assert.rejects(
        call('answer', { request: card.id, action: 'decline' }),
      )
    },
  )
}
