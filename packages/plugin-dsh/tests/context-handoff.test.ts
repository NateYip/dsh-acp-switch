import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import { streamStep } from '../src/host/stream-adapter.js'
import {
  buildWatermark,
  extractTranscript,
  makeAssistantEntry,
  planHandoff,
} from '../src/host/context-handoff.js'
import type { HistoryMessage, Message } from '../src/host/dsh.js'
import type { Answer, Binding, Publish } from '../src/shared/events.js'
import { fakeHost, fixture } from './fixture.js'

const userMsg = (text: string): HistoryMessage => ({
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
})

const nativeReply = (
  text: string,
  model = 'deepseek-chat',
): HistoryMessage => ({
  role: 'assistant',
  source: { kind: 'model', provider: 'deepseek', model },
  content: [
    { type: 'reasoning', text: 'private reasoning that must stay out' },
    { type: 'text', text },
  ],
})

const acpReply = (text: string, model: string): HistoryMessage => ({
  role: 'assistant',
  source: { kind: 'model', provider: 'acp-switch', model },
  content: [{ type: 'text', text }],
})

test('planHandoff syncs prior DSH history on first switch, skips consecutive same-agent turns, and sends only missed turns on return', () => {
  const ownModel = 'ACP · Cursor'

  // Turn 1: User already chatted with DSH native, then switches to Cursor.
  const t1Messages: HistoryMessage[] = [
    userMsg('Explain acp_delegate'),
    nativeReply('acp_delegate delegates subtasks via a tool.'),
    userMsg('What about diff rendering?'),
    {
      role: 'developer',
      source: { kind: 'tool-registry' },
      content: [{ type: 'tool-addition', toolName: 'read_file' }],
    },
  ]
  const p1 = planHandoff({
    messages: t1Messages,
    currentInputCount: 1,
    mark: null,
    enabled: true,
  })
  assert.equal(p1.missedCount, 2)
  assert.ok(p1.prefix)
  assert.match(p1.prefix, /\[Context Handoff\]/)
  assert.match(p1.prefix, /Explain acp_delegate/)
  assert.match(p1.prefix, /Assistant \(DSH · deepseek-chat\):/)
  assert.match(p1.prefix, /acp_delegate delegates subtasks via a tool\./)
  assert.doesNotMatch(p1.prefix, /private reasoning/)
  assert.doesNotMatch(p1.prefix, /What about diff rendering\?/)

  const reply1 = makeAssistantEntry(ownModel, [
    'DiffBlock comes from DSH UI primitives.',
  ])!
  const mark1 = buildWatermark([...p1.all, reply1], 1)

  // Turn 2: Consecutive turn on the same ACP agent -> zero handoff injection.
  const t2Messages: HistoryMessage[] = [
    ...t1Messages.slice(0, 3),
    acpReply('DiffBlock comes from DSH UI primitives.', ownModel),
    userMsg('And terminal output?'),
  ]
  const p2 = planHandoff({
    messages: t2Messages,
    currentInputCount: 1,
    mark: mark1,
    enabled: true,
  })
  assert.equal(p2.missedCount, 0)
  assert.equal(p2.prefix, undefined)

  const reply2 = makeAssistantEntry(ownModel, [
    'TerminalBlock renders terminal logs.',
  ])!
  const mark2 = buildWatermark([...p2.all, reply2], 2)

  // Turns 3 & 4 happen on another ACP agent (Codex) and DSH native, then user returns to Cursor on Turn 5.
  const t5Messages: HistoryMessage[] = [
    ...t2Messages,
    acpReply('TerminalBlock renders terminal logs.', ownModel),
    userMsg('Switch to Codex: check registry'),
    acpReply('Codex uses codex-acp adapter.', 'ACP · Codex'),
    userMsg('Back to Cursor: summarize what Codex found'),
  ]
  const p5 = planHandoff({
    messages: t5Messages,
    currentInputCount: 1,
    mark: mark2,
    enabled: true,
  })
  assert.equal(p5.missedCount, 2)
  assert.ok(p5.prefix)
  assert.match(p5.prefix, /Switch to Codex: check registry/)
  assert.match(p5.prefix, /Assistant \(ACP · Codex\):/)
  assert.match(p5.prefix, /Codex uses codex-acp adapter\./)
  assert.doesNotMatch(p5.prefix, /Explain acp_delegate/)
  assert.doesNotMatch(p5.prefix, /TerminalBlock renders terminal logs\./)
  assert.doesNotMatch(p5.prefix, /Back to Cursor: summarize what Codex found/)
})

test('planHandoff falls back cleanly after DSH compaction and respects skipInitial and preference toggle', () => {
  const ownModel = 'ACP · Cursor'

  // Simulate an old watermark whose messages were replaced by a DSH compaction summary.
  const oldMark = buildWatermark(
    extractTranscript([
      userMsg('old turn 1'),
      acpReply('old reply 1', ownModel),
    ]),
    1,
  )
  const compactedMessages: HistoryMessage[] = [
    {
      role: 'user',
      source: { kind: 'compaction-checkpoint' },
      content: [{ type: 'text', text: 'Summary of earlier discussion.' }],
    },
    userMsg('New question on DSH native'),
    nativeReply('Native answer after compaction.'),
    userMsg('Continue on Cursor'),
  ]
  const compactedPlan = planHandoff({
    messages: compactedMessages,
    currentInputCount: 1,
    mark: oldMark,
    enabled: true,
  })
  assert.equal(compactedPlan.missedCount, 3)
  assert.ok(compactedPlan.prefix)
  assert.match(compactedPlan.prefix, /Conversation Summary:/)
  assert.match(compactedPlan.prefix, /Summary of earlier discussion\./)
  assert.match(compactedPlan.prefix, /Native answer after compaction\./)

  // skipInitial (fresh/loaded session) skips prior history on first turn.
  const freshPlan = planHandoff({
    messages: compactedMessages,
    currentInputCount: 1,
    mark: { tail: [], count: 0, skipInitial: true },
    enabled: true,
  })
  assert.equal(freshPlan.missedCount, 0)
  assert.equal(freshPlan.prefix, undefined)

  // Disabled preference skips injection.
  const disabledPlan = planHandoff({
    messages: compactedMessages,
    currentInputCount: 1,
    mark: null,
    enabled: false,
  })
  assert.equal(disabledPlan.missedCount, 0)
  assert.equal(disabledPlan.prefix, undefined)
})

test('plan removal checks the full visible timeline, including turns before the handoff delta', () => {
  const messages = ['create', 'remove'].map((id) => ({ ...userMsg(id), id }))
  const mark = buildWatermark(extractTranscript(messages.slice(0, 1)))
  const project = (startInput?: string) =>
    planHandoff({
      messages,
      currentInputCount: 0,
      enabled: true,
      mark: { ...mark, startInput },
      activity: (id) => [
        {
          speaker: 'A',
          event:
            id === 'create'
              ? {
                  sessionUpdate: 'plan_update',
                  plan: {
                    type: 'markdown',
                    planId: 'p',
                    content: 'first plan',
                  },
                }
              : { sessionUpdate: 'plan_removed', planId: 'p' },
        },
      ],
    })
  const delta = project()
  assert.doesNotMatch(delta.prefix!, /first plan/)
  assert.match(delta.prefix!, /Removed: p/)
  const limited = project('remove')
  assert.doesNotMatch(limited.prefix!, /Removed:/)
  assert.deepEqual(
    limited.timeline.map((entry) => entry.text),
    ['remove'],
  )
})

test('long history preserves exact text, tool identity and status without duplicating the current prompt', () => {
  const long = '  start\r\n' + 'A'.repeat(25000) + 'end  '
  const plan = planHandoff({
    messages: [
      userMsg('first'),
      ...Array.from({ length: 50 }, (_, i) => nativeReply(`reply-${i}`)),
      nativeReply(long),
      {
        role: 'assistant',
        content: [{ type: 'tool-call', name: 'read', id: 'call1' }],
      },
      {
        role: 'tool',
        toolCallId: 'call1',
        isError: true,
        content: 'private output',
      },
      { ...userMsg('same question'), id: 'earlier' },
      { ...userMsg('same question'), id: 'now' },
      {
        ...userMsg('private host context'),
        source: { kind: 'runtime-context' },
      },
    ],
    currentInputIds: ['now'],
    currentInputCount: 1,
    mark: null,
    enabled: true,
  })
  assert.ok(plan.prefix?.includes(long))
  assert.match(plan.prefix!, /first[\s\S]+reply-49/)
  assert.match(plan.prefix!, /#call1: read[\s\S]*Tool \(call1\):\nfailed/)
  assert.doesNotMatch(plan.prefix!, /private|omitted|truncated/)
  assert.equal(plan.prefix?.match(/same question/g)?.length, 1)
})

test('streamStep prepends standard ACP text handoff without polluting stored user events and advances SQLite watermark only on delivery', async (t) => {
  const { s, row } = await fixture(t)
  let syncEnabled = true
  const session = 'dsh-session-handoff'
  const owner = {
    id: session,
    session: {},
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    model: { current: () => undefined, select() {} },
  }
  s.db.bind(session, row, null)
  const bridge = new NativeBridge(
    fakeHost({
      llm: { registerAdapter() {} },
      on() {},
      agents: new Map([[session, owner]]),
      workingDirectory: { host: () => null, get: () => row.cwd },
    }),
    s,
    () => syncEnabled,
  )
  const binding: Binding = { ...row, session, previous: null }
  const ownModel = 'ACP · ' + s.db.agent(row.agent).name

  const receivedPrefixes: Array<string | undefined> = []
  const origPrompt = s.prompt.bind(s)
  t.mock.method(
    s,
    'prompt',
    async (
      id: string,
      input: Parameters<typeof s.prompt>[1],
      gateway?: boolean,
      timeout?: number,
      publish?: Publish,
      requestId?: string,
      contextPrefix?: Parameters<typeof s.prompt>[6],
    ): Promise<Answer> => {
      receivedPrefixes.push(
        typeof contextPrefix === 'string'
          ? contextPrefix
          : contextPrefix?.render(),
      )
      return origPrompt(
        id,
        input,
        gateway,
        timeout,
        publish,
        requestId,
        contextPrefix,
      )
    },
  )

  const runTurn = async (
    turn: number,
    text: string,
    history: HistoryMessage[],
  ) => {
    const input: Message[] = [
      { source: { kind: 'user' }, content: [{ type: 'text', text }] },
    ]
    const chunks: string[] = []
    for await (const ev of streamStep(
      bridge,
      session,
      {
        row: binding,
        turn,
        input,
        signal: new AbortController().signal,
      },
      history,
    )) {
      if (ev.type === 'block-end' && ev.block.type === 'text') {
        chunks.push(ev.block.text)
      }
    }
    return chunks.join('\n')
  }

  // Turn 1: Switching into ACP after an existing DSH native turn.
  const h1: HistoryMessage[] = [
    userMsg('Native first question'),
    nativeReply('Native first answer'),
    userMsg('Now ACP take over'),
  ]
  const reply1 = await runTurn(1, 'Now ACP take over', h1)
  assert.ok(receivedPrefixes[0])
  assert.match(receivedPrefixes[0]!, /Native first question/)
  assert.match(receivedPrefixes[0]!, /Native first answer/)
  // Stored local ACP replay event must only contain the real user prompt.
  const storedPrompts = s.db
    .history(row.id)
    .filter((e) => e.sessionUpdate === 'user')
  assert.equal(storedPrompts.length, 1)
  assert.equal(
    storedPrompts[0].sessionUpdate === 'user' &&
      storedPrompts[0].prompt_parts.every(
        (p) => p.type !== 'text' || !p.text.includes('[Context Handoff]'),
      ),
    true,
  )

  // Turn 2: Consecutive turn on the same ACP agent -> no prefix injected.
  const h2: HistoryMessage[] = [
    ...h1,
    acpReply(reply1, ownModel),
    userMsg('Follow up on same ACP'),
  ]
  const reply2 = await runTurn(2, 'Follow up on same ACP', h2)
  assert.equal(receivedPrefixes[1], undefined)

  // Turn 3: Another agent spoke in between -> only that missed turn is handed off.
  const h3: HistoryMessage[] = [
    ...h2,
    acpReply(reply2, ownModel),
    userMsg('Asked Codex something'),
    acpReply('Codex answered here', 'ACP · Codex'),
    userMsg('Back to original ACP'),
  ]
  await runTurn(3, 'Back to original ACP', h3)
  assert.ok(receivedPrefixes[2])
  assert.match(receivedPrefixes[2]!, /Asked Codex something/)
  assert.match(receivedPrefixes[2]!, /Codex answered here/)
  assert.doesNotMatch(receivedPrefixes[2]!, /Native first question/)

  // Turn 4: Preference disabled -> no prefix even after missed turns.
  syncEnabled = false
  const h4: HistoryMessage[] = [
    ...h3,
    acpReply('ok', ownModel),
    userMsg('Another native turn'),
    nativeReply('Another native reply'),
    userMsg('Back with sync disabled'),
  ]
  await runTurn(4, 'Back with sync disabled', h4)
  assert.equal(receivedPrefixes[3], undefined)
})

test('switching between ACP sessions retrieves activity by visible input ID only', async (t) => {
  const { s, row } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
    () => true,
  )
  const session = 'conversation'
  const first = { ...userMsg('hello'), id: 'msg-A' }
  const delivered: string[] = []
  for await (const ev of streamStep(
    bridge,
    session,
    {
      row: { ...row, session, previous: null },
      turn: 1,
      input: [
        {
          id: first.id,
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'hello' }],
        },
      ],
      signal: new AbortController().signal,
    },
    [first],
  )) {
    if (ev.type === 'text-delta') delivered.push(ev.text)
  }
  const planFor = (id: string, owner = session, cwd = row.cwd) =>
    planHandoff({
      messages: [
        { ...first, id },
        acpReply(delivered.join(''), 'ACP · Fixture'),
        userMsg('continue'),
      ],
      currentInputCount: 1,
      enabled: true,
      mark: null,
      activity: (input) => s.db.handoffActivity(owner, input, cwd),
    }).prefix!
  const prefix = planFor(first.id)
  assert.match(prefix, /读文件[\s\S]*completed[\s\S]*Echo hello/)
  assert.equal(prefix.match(/Echo hello/g)?.length, 1)
  assert.doesNotMatch(planFor('same-text-different-id'), /读文件/)
  assert.doesNotMatch(planFor(first.id, 'another-session'), /读文件/)
  assert.doesNotMatch(
    planFor(first.id, session, '/another-workspace'),
    /读文件/,
  )
  s.db.remove(row.id)
  assert.doesNotMatch(planFor(first.id), /读文件/)
})
