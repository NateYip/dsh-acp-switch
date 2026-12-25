import assert from 'node:assert/strict'
import { Conversation } from '@acp-switch/core'
import { prompt } from '@acp-switch/core/acp'
import { History } from '@acp-switch/core/history'

const chat = new Conversation()
const a = { instance: 'A', sessionId: 'one' }
const b = { instance: 'B', sessionId: 'two' }

// Simulate ACP responses locally. The stdio version lives in handoff.test.mjs.
async function turn(target, text, reply, tool) {
  let background
  await prompt(chat, {
    target,
    text,
    // Only the public diagnostic from this demo may enter the shared journal.
    shareToolDetails: (update) => update.rawOutput?.publicDiagnostic,
    async send({ sessionId, prompt }, observe) {
      assert.equal(prompt.at(-1).text, text)
      background = prompt
        .slice(0, -1)
        .map((block) => block.text)
        .join('')
      if (tool) observe({ sessionId, update: tool })
      observe({
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: reply },
        },
      })
      return { stopReason: 'end_turn' }
    },
  })
  console.log(`${target.instance} received:`, background || '(no history)')
  return background
}

await turn(a, 'Run tests', 'One failure', {
  sessionUpdate: 'tool_call',
  toolCallId: 'test-1',
  title: 'Test',
  status: 'failed',
  rawOutput: {
    publicDiagnostic: 'Expected 42, got 41',
    privateNote: 'not shared',
  },
})
const toB = await turn(b, 'Explain the failure', 'Check the upper bound')
assert.match(toB, /One failure/)
assert.doesNotMatch(toB, /not shared/)

// In a real host, check the current user's authorization on every read.
const history = new History(chat.source, () => true)
const [hit] = history.search('Expected 42').items
assert.equal(
  history.read({ id: hit.id, field: 'detail' }).text,
  'Expected 42, got 41',
)

const back = await turn(a, 'Review the diagnosis', 'Agreed')
assert.match(back, /Check the upper bound/)
assert.doesNotMatch(back, /Run tests|One failure/)
