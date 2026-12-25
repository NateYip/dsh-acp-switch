import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { PassThrough } from 'node:stream'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { Service } from '../src/core/service.js'
import { TurnManager } from '../src/core/turn-manager.js'
import { NativeBridge } from '../src/host/bridge.js'
import { fixture, fakeHost } from './fixture.js'
import { streamStep } from '../src/host/stream-adapter.js'
import { project, transcripts } from '../src/ui/adapters/project-events.js'
import { cardActions } from '../src/ui/adapters/approval.js'
import {
  ACP_ACTIVITY_KIND,
  acpActivityDefinition,
} from '../src/ui/adapters/chat-activity.js'
import {
  ACP_QUESTION_KIND,
  createApprovalPublisher,
  selectAcpQuestion,
} from '../src/ui/adapters/composer-approval.js'
import type {
  Channel,
  ConversationMatch,
  PendingInteraction,
  State,
  UiContext,
} from '../src/ui/types.js'
import type { Storage } from '../src/infrastructure/storage/index.js'
import type { Link } from '../src/infrastructure/acp/link.js'
import type { StoredEvent, VisibleQuestion } from '../src/shared/events.js'
import {
  canLogin,
  loginArgs,
  type TerminalProvider,
} from '../src/infrastructure/acp/terminal-login.js'

test(
  'a stalled cancellation detaches only its turn, preserving another live session on the same transport',
  { timeout: 10000 },
  async (t) => {
    const { s, call, row, id, a, cwd } = await fixture(t)
    const other = await call('new')
    const link = s.link(a.id, cwd)
    const first = s.prompt(id, { text: 'stuck' })
    const second = s.prompt(other.id, { text: 'ask' })
    for (let i = 0; i < 100 && !link.questions.items().length; i++)
      await delay(10)
    assert.equal(s.busy.size, 2)
    s.cancel(row)
    assert.equal((await first).stopReason, 'cancelled')
    assert.equal(link.closed, false)
    const q = link.questions.items()[0]
    assert.equal(q.params.sessionId, other.sid)
    await call('answer', { request: q.id, optionId: 'ok' })
    assert.equal((await second).stopReason, 'end_turn')
    link.update(row.sid, {
      sessionUpdate: 'session_info_update',
      title: 'stale',
    })
    assert.notEqual(s.db.get(id).title, 'stale')
    assert.equal(
      (await s.prompt(other.id, { text: 'again' })).answer,
      'Echo again',
    )
  },
)

test('renaming works without opening remote history and uses the normalized agent title', async (t) => {
  const { s, id, call } = await fixture(t)
  assert.equal(
    await call('rename', { id, title: '  hello   there ' }),
    'hello there',
  )
  assert.equal(s.db.get(id).title, 'hello there')
  await call('rename', { sid: 'remote', title: 'remote title' })
  assert.equal((await call('list')).sessions[0].title, 'remote title')
  assert.equal(s.db.list().length, 1)
  await assert.rejects(call('rename', { id, title: '   ' }))
  const minimal = await fixture(t, {}, true)
  await assert.rejects(
    minimal.call('rename', { id: minimal.id, title: 'unsupported' }),
    /不支持/,
  )
})

test('child text stays out of native answers, notices are temporary and child capabilities are scoped', async (t) => {
  const { s, row, id, call, a, cwd } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  s.db.bind('demo', row, null)
  const chunks = []
  for await (const e of streamStep(bridge, 'demo', {
    row: { ...row, session: 'demo', previous: null },
    turn: 4,
    signal: new AbortController().signal,
    input: [
      {
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'features' }],
      },
    ],
  }))
    if (e.type === 'text-delta') chunks.push(e.text)
  assert.equal(chunks.join(''), 'Echo features')
  assert.equal(s.db.get(id).title, 'features')
  const history = s.db.details('demo', 4)
  const { root, children } = transcripts(history)
  assert.equal(children.size, 1)
  assert.equal(
    project(root).items.filter((e) => e.sessionUpdate === 'plan_update').length,
    2,
  )
  assert.equal(
    project(root).items.find((e) => e.sessionUpdate === 'compaction_update')
      ?.summary?.length,
    1,
  )
  assert.equal(
    s.db.history(id).some((e) => e.sessionUpdate === 'notice'),
    false,
  )
  const menu = () => bridge.call('menu', { session: 'demo', cwd })
  const notice = (await menu()).notices![0]
  assert.equal(notice.title, '测试通知')
  await bridge.call('dismissNotice', {
    session: 'demo',
    id,
    noticeId: notice.id,
  })
  assert.deepEqual((await menu()).notices, [])
  const child = (await menu()).children![0]
  const events = children.get(child.id)!
  assert.equal(
    project(events).items.find((e) => e.sessionUpdate === 'session_message')
      ?.content?.length,
    1,
  )
  const stop = {
    session: 'demo',
    id,
    childId: child.id,
    cancelKey: child.cancelKey!,
  }
  await assert.rejects(
    bridge.call('cancelChild', { ...stop, session: 'unrelated' }),
  )
  for (const op of ['open', 'delete'] as const)
    await assert.rejects(call(op, { sid: child.id }), /子 Agent/)
  await assert.rejects(
    call('rename', { sid: child.id, title: 'invalid' }),
    /子 Agent/,
  )
  await bridge.call('cancelChild', stop)
  for (let i = 0; i < 100 && (await menu()).children![0].state !== 'idle'; i++)
    await delay(10)
  assert.equal((await menu()).children![0].reason, 'cancelled')
  await assert.rejects(bridge.call('cancelChild', stop))
  const link = s.link(a.id, cwd)
  link.update(child.id, {
    sessionUpdate: 'subagent_update',
    sessionId: 'nested',
    cwd: '/tmp',
  })
  link.update('nested', {
    sessionUpdate: 'subagent_update',
    sessionId: child.id,
  })
  assert.equal(link.children.get(child.id)?.parent, row.sid)
  assert.equal(link.children.cwd('nested', cwd), '/tmp')
  await call('close', { id })
  assert.equal(link.children.get('nested'), undefined)
  await assert.rejects(call('open', { sid: child.id }), /子 Agent/)
})

test('live updates remain on their original native card across turns and between prompts', async (t) => {
  const { s, row, id, a, cwd } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  s.db.bind('session', row, null)
  const step = async (turn: number, text: string) => {
    for await (const _ of streamStep(bridge, 'session', {
      row: { ...row, session: 'session', previous: null },
      turn,
      signal: new AbortController().signal,
      input: [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }],
    })) {
      /* drain the native stream */
    }
  }
  await step(1, 'features')
  const version = s.db.turnVersions('session')[1]
  const link = s.link(a.id, cwd)
  link.update(row.sid, {
    sessionUpdate: 'compaction_update',
    compactionId: 'summary',
    status: 'completed',
    summary: [{ type: 'text', text: 'final' }],
  })
  assert.ok(s.db.turnVersions('session')[1] > version)
  const child = link.children.list(row.sid)[0]
  link.update(child.id, {
    sessionUpdate: 'tool_call',
    toolCallId: 'pending',
    title: 'work',
    status: 'in_progress',
  })
  link.update(row.sid, {
    sessionUpdate: 'subagent_update',
    sessionId: child.id,
    state: { state: 'idle', stopReason: 'cancelled' },
  })
  await step(2, 'revise')
  const original = transcripts(s.db.details('session', 1))
  const { items } = project(original.root)
  assert.equal(items.filter((e) => e.sessionUpdate === 'plan_update').length, 1)
  assert.deepEqual(items.find((e) => e.sessionUpdate === 'plan_update')?.plan, {
    type: 'markdown',
    planId: 'notes',
    content: '修订计划',
  })
  assert.deepEqual(
    items.find((e) => e.sessionUpdate === 'compaction_update')?.summary,
    [{ type: 'text', text: 'final' }],
  )
  assert.equal(
    project(original.children.get(child.id)!).items.find(
      (e) =>
        e.sessionUpdate === 'tool_call' &&
        e.toolCallId === 'pending' &&
        e.status === 'cancelled',
    )?.sessionUpdate,
    'tool_call',
  )
  assert.ok(
    !s.db.details('session', 2).some((e) => e.sessionUpdate === 'plan_update'),
  )
  assert.equal(s.db.get(id).sid, row.sid)
})

test('client terminals inherit their child workspace and reject a different session ID', async (t) => {
  const { s, id, call, cwd, question } = await fixture(t, { localTools: true })
  const work = join(realpathSync(cwd), 'worker')
  mkdirSync(work)
  const task = s.prompt(id, { text: 'child-terminal' })
  const approval = await question()
  assert.equal(approval.child, '独立工作区')
  assert.equal(approval.cwd, work)
  assert.ok(
    approval.kind === 'local' &&
      'cwd' in approval.params &&
      approval.params.cwd === work,
  )
  await call('answer', { request: approval.id, action: 'accept' })
  assert.equal((await task).stopReason, 'end_turn')
  const terminal = s.db
    .history(id)
    .findLast((e) => e.sessionUpdate === 'terminal')
  assert.equal(terminal?.childId, approval.params.sessionId)
  assert.equal(terminal?.output.trim(), work)
})

test('replay retains the child log but grants no live state or controls', async (t) => {
  const { s, call, a, cwd } = await fixture(t)
  const row = await call('open', { sid: 'replayed-parent', mode: 'load' })
  const link = s.link(a.id, cwd)
  const child = link.children.get('past-child')
  assert.ok(child)
  assert.equal(child.cancelKey, undefined)
  assert.equal(child.state, undefined)
  assert.ok(s.db.history(row.id).some((e) => e.childId === 'past-child'))
  await assert.rejects(link.cancelChild(row.sid, child.id, 'historical'))
})

test('child-only approval cancellation answers the pending request and allows the parent to finish', async (t) => {
  const { s, call, id, question, a, cwd } = await fixture(t)
  const result = s.prompt(id, { text: 'child-approval' })
  const q = await question()
  assert.equal(q.child, '检查员')
  const child = s.link(a.id, cwd).children.get(q.params.sessionId!)!
  await call('cancelChild', {
    id,
    childId: child.id,
    session: 's',
    cancelKey: child.cancelKey!,
  })
  assert.match((await result).answer, /权限结果 cancelled/)
  assert.equal((await call('state', { id })).questions.length, 0)
})

test('ID-based events replace, patch, remove and clear without mutating stored events', () => {
  const events: StoredEvent[] = [
    {
      seq: 1,
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'a', content: 'first' },
    },
    {
      seq: 2,
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'b', entries: [] },
    },
    {
      seq: 3,
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'a', entries: [] },
    },
    { seq: 4, sessionUpdate: 'plan_removed', planId: 'b' },
    { seq: 5, sessionUpdate: 'plan_removed', planId: 'unknown' },
    {
      seq: 6,
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'c',
      content: { type: 'text', text: 'part' },
    },
    {
      seq: 7,
      sessionUpdate: 'session_message_chunk',
      messageId: 'm',
      content: { type: 'text', text: 'hello' },
    },
    {
      seq: 8,
      sessionUpdate: 'compaction_update',
      compactionId: 'c',
      status: 'completed',
      summary: [{ type: 'text', text: 'new' }],
    },
    {
      seq: 9,
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'c',
      content: { type: 'text', text: ' summary' },
    },
    {
      seq: 10,
      sessionUpdate: 'session_message',
      messageId: 'm',
      senderSessionId: 'parent',
    },
    {
      seq: 11,
      sessionUpdate: 'session_message_chunk',
      messageId: 'm',
      content: { type: 'text', text: ' world' },
    },
  ]
  const before = structuredClone(events)
  const { items } = project(events)
  assert.deepEqual(
    items.map((e) => e.seq),
    [1, 6, 7],
  )
  assert.equal(
    items.find((e) => e.sessionUpdate === 'plan_update')?.plan.type,
    'items',
  )
  assert.deepEqual(
    items.find((e) => e.sessionUpdate === 'compaction_update')?.summary,
    [{ type: 'text', text: 'new summary' }],
  )
  assert.deepEqual(
    items.find((e) => e.sessionUpdate === 'session_message')?.content,
    [{ type: 'text', text: 'hello world' }],
  )
  assert.deepEqual(events, before)
  events.push({
    seq: 12,
    sessionUpdate: 'compaction_update',
    compactionId: 'c',
    status: 'completed',
    summary: null,
  })
  assert.equal(
    project(events).items.find((e) => e.sessionUpdate === 'compaction_update')
      ?.summary,
    null,
  )
})

test('approval cards map exact ACP decisions and fall back for asymmetric options', async () => {
  const q: VisibleQuestion = {
    kind: 'permission',
    agent: 'Agent',
    id: 'q',
    cwd: '/tmp',
    params: {
      sessionId: 's',
      toolCall: { toolCallId: 't' },
      options: [
        { kind: 'reject_once', name: 'Allow', optionId: 'deny' },
        { kind: 'allow_once', name: 'Deny', optionId: 'grant' },
        { kind: 'allow_always', name: 'Always', optionId: 'save' },
        { kind: 'reject_always', name: 'Never', optionId: 'never' },
      ],
    },
  }
  const sent: unknown[] = []
  const send = async (value: unknown) => {
    sent.push(value)
  }
  const actions = cardActions(q, send)!
  await actions.onAllow()
  await actions.onReject()
  if ('remember' in actions) await actions.remember!.onAllow()
  assert.deepEqual(sent, [
    { optionId: 'grant' },
    { optionId: 'deny' },
    { optionId: 'save' },
  ])
  q.params.options.pop()
  assert.equal(cardActions(q, send), undefined)
})

test('chat activity node anchors live tools at step/start and transitions cleanly on turn/end', () => {
  const openLoc = {
    kind: 'step' as const,
    turn: { turn: 3, status: 'open' as const },
  }
  const closedLoc = {
    kind: 'turn' as const,
    turn: { turn: 3, status: 'closed' as const },
  }
  const step1 = { event: { type: 'step/start', seq: 12, data: { turn: 3 } }, location: openLoc }
  const step2 = { event: { type: 'step/start', seq: 15, data: { turn: 3 } }, location: openLoc }
  const end = { event: { type: 'turn/end', seq: 18, data: { turn: 3 } }, location: closedLoc }
  assert.deepEqual(acpActivityDefinition.match(step1.event), { id: '3', role: 'start' })
  assert.deepEqual(acpActivityDefinition.match(end.event), { id: '3', role: 'update' })
  assert.equal(acpActivityDefinition.match({ type: 'user/message', seq: 11, data: { turn: 3 } }), null)

  let state = acpActivityDefinition.start(
    { key: 'acp-activity:3', id: '3', matches: [step1], start: step1 },
    step1,
  )
  const liveNode = acpActivityDefinition.buildViewNode({
    key: 'acp-activity:3',
    id: '3',
    state,
    start: step1,
    matches: [step1],
  })!
  assert.equal(liveNode.kind, ACP_ACTIVITY_KIND)
  // Before any assistant event arrives, keep the live tool row after user/message (e.g. seq 13).
  assert.ok(liveNode.anchorSeq > 13)
  assert.equal(liveNode.groupTree, 'turn')
  assert.deepEqual(liveNode.data, { turn: 3, closed: false })

  // Non-visible block-start must not anchor ahead of turn-process (firstVisibleSeq - 0.1).
  const blockStartChunk: ConversationMatch = {
    event: {
      type: 'assistant/live-chunk',
      seq: 13.5,
      data: {
        turn: 3,
        step: 1,
        chunk: { type: 'block-start', index: 0, blockType: 'text' },
      },
    },
    location: step1.location,
  }
  state = acpActivityDefinition.update(
    {
      key: 'acp-activity:3',
      id: '3',
      state,
      start: step1,
      matches: [step1, blockStartChunk],
    },
    blockStartChunk,
  )
  assert.ok(
    acpActivityDefinition.buildViewNode({
      key: 'acp-activity:3',
      id: '3',
      state,
      start: step1,
      matches: [step1, blockStartChunk],
    })!.anchorSeq > 13,
  )

  const liveChunk: ConversationMatch = {
    event: {
      type: 'assistant/live-chunk',
      seq: 13.66,
      data: {
        turn: 3,
        step: 1,
        chunk: { type: 'text-delta', index: 0, text: 'hi' },
      },
    },
    location: step1.location,
  }
  state = acpActivityDefinition.update(
    {
      key: 'acp-activity:3',
      id: '3',
      state,
      start: step1,
      matches: [step1, blockStartChunk, liveChunk],
    },
    liveChunk,
  )
  const streamingNode = acpActivityDefinition.buildViewNode({
    key: 'acp-activity:3',
    id: '3',
    state,
    start: step1,
    matches: [step1, blockStartChunk, liveChunk],
  })!
  assert.equal(streamingNode.anchorSeq, 13.61)

  const assistantMsg: ConversationMatch = {
    event: { type: 'assistant/message', seq: 14, data: { turn: 3, step: 1 } },
    location: step1.location,
  }
  state = acpActivityDefinition.update(
    {
      key: 'acp-activity:3',
      id: '3',
      state,
      start: step1,
      matches: [step1, blockStartChunk, liveChunk, assistantMsg],
    },
    assistantMsg,
  )
  state = acpActivityDefinition.update(
    {
      key: 'acp-activity:3',
      id: '3',
      state,
      start: step1,
      matches: [step1, blockStartChunk, liveChunk, assistantMsg, step2],
    },
    step2,
  )
  state = acpActivityDefinition.update(
    {
      key: 'acp-activity:3',
      id: '3',
      state,
      start: step1,
      matches: [step1, blockStartChunk, liveChunk, assistantMsg, step2, end],
    },
    end,
  )
  const closedNode = acpActivityDefinition.buildViewNode({
    key: 'acp-activity:3',
    id: '3',
    state,
    start: step1,
    matches: [step1, blockStartChunk, liveChunk, assistantMsg, step2, end],
  })!
  // In a live session, DSH assistant-step stays at firstVisibleSeq (13.66), so
  // acp-activity must stay at 13.61 instead of jumping after it to 13.95.
  assert.equal(closedNode.anchorSeq, 13.61)
  assert.deepEqual(closedNode.data, { turn: 3, closed: true })

  // Reloaded history has no live-chunk: strictly after turn-process (13.9), before assistant/message (14).
  let reloadedState = acpActivityDefinition.start(
    { key: 'acp-activity:3', id: '3', matches: [step1], start: step1 },
    step1,
  )
  reloadedState = acpActivityDefinition.update(
    {
      key: 'acp-activity:3',
      id: '3',
      state: reloadedState,
      start: step1,
      matches: [step1, assistantMsg],
    },
    assistantMsg,
  )
  reloadedState = acpActivityDefinition.update(
    {
      key: 'acp-activity:3',
      id: '3',
      state: reloadedState,
      start: step1,
      matches: [step1, assistantMsg, end],
    },
    end,
  )
  assert.equal(
    acpActivityDefinition.buildViewNode({
      key: 'acp-activity:3',
      id: '3',
      state: reloadedState,
      start: step1,
      matches: [step1, assistantMsg, end],
    })!.anchorSeq,
    13.95,
  )

  // A cancelled/error turn without assistant output anchors just before turn/end (after user/message).
  const emptyStart = acpActivityDefinition.start(
    { key: 'acp-activity:4', id: '4', start: step1, matches: [step1] },
    step1,
  )
  const emptyEnd = acpActivityDefinition.update(
    { key: 'acp-activity:4', id: '4', state: emptyStart, start: step1, matches: [step1, end] },
    end,
  )
  const emptyNode = acpActivityDefinition.buildViewNode({
    key: 'acp-activity:4',
    id: '4',
    state: emptyEnd,
    start: step1,
    matches: [step1, end],
  })!
  assert.equal(emptyNode.anchorSeq, 17.95)
})

test('composer approval publisher mirrors live questions and yields while the settings modal is open', () => {
  const published: PendingInteraction[] = []
  const ctx = {
    uiSession: {
      registerPendingInteraction<T extends PendingInteraction>() {
        return (item: T) => {
          published.push(item)
          return () => {
            const idx = published.indexOf(item)
            if (idx >= 0) published.splice(idx, 1)
          }
        }
      },
    },
  } as unknown as UiContext
  const publisher = createApprovalPublisher(ctx)
  assert.equal(publisher.available, true)

  const listeners = new Set<() => void>()
  let state: State = { agents: [], questions: [], session: 's1', params: {} }
  const bus = {
    get: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  } as unknown as Channel
  const emit = (next: Partial<State>) => {
    state = { ...state, ...next }
    listeners.forEach((fn) => fn())
  }

  const stop = publisher.track('s1', bus)
  assert.equal(published.length, 0)
  const q: VisibleQuestion = {
    kind: 'permission',
    agent: 'Cursor',
    id: 'req-1',
    cwd: '/tmp',
    params: { sessionId: 's', toolCall: { toolCallId: 't' }, options: [] },
  }
  emit({ questions: [q] })
  assert.equal(published.length, 1)
  assert.equal(published[0].key, ACP_QUESTION_KIND + ':req-1')
  assert.equal(selectAcpQuestion({ pendingInteraction: published[0] })?.bus, bus)
  assert.equal(selectAcpQuestion({ pendingInteraction: { key: 'x', kind: 'other', sessionId: 's1' } }), null)

  emit({ manage: true })
  assert.equal(published.length, 0)

  emit({ manage: false })
  assert.equal(published.length, 1)

  stop()
  assert.equal(published.length, 0)
})

test('turn manager idle watchdog resets on activity, pauses during pending approval, and times out on silence', async () => {
  const row = {
    id: 'chat-1',
    agent: 'cursor',
    cwd: '/tmp',
    sid: 'sid-1',
    title: 'Test',
  }
  const released = Promise.withResolvers<string>()
  const db = {
    get: () => row,
    linked: () => 'silent',
    changed: released.resolve,
    append: () => 1,
    draft: () => {},
    setTitle: () => {},
    touch: () => {},
  } as unknown as Storage

  const makeLink = (opts: {
    hasPending?: () => boolean
    onPrompt: (
      session: { onActivity?: () => void; collect?: string[] },
      signal?: AbortSignal,
    ) => Promise<{ stopReason: 'end_turn' }>
  }) => {
    const session: { onActivity?: () => void; collect?: string[]; notices: [] } = {
      notices: [],
    }
    const link = {
      caps: { promptCapabilities: {} },
      sessions: new Map([[row.sid, session]]),
      questions: { cancel: () => {} },
      tools: { close: () => {} },
      conn: { agent: { notify: async () => {} } },
      isolate: () => {},
      open: async () => {},
      hasPendingQuestion: () => opts.hasPending?.() ?? false,
      request: async (
        _method: string,
        _params: unknown,
        ms: number | null,
        signal?: AbortSignal,
      ) => {
        assert.equal(ms, null)
        return opts.onPrompt(session, signal)
      },
    }
    ;(link as unknown as { ready: Promise<typeof link> }).ready = Promise.resolve(link)
    return link as unknown as Link
  }

  // 1. Live activity pulses keep a turn alive well beyond a single idle window.
  const activeManager = new TurnManager(
    db,
    () =>
      makeLink({
        onPrompt: async (session) => {
          for (let i = 0; i < 4; i++) {
            await delay(30)
            session.onActivity?.()
          }
          session.collect?.push('ok')
          return { stopReason: 'end_turn' }
        },
      }),
  )
  const active = await activeManager.prompt(row.id, { text: 'work' }, false, 60)
  assert.equal(active.answer, 'ok')

  // 2. Waiting for a pending approval pauses timeout until the user responds.
  let waiting = true
  const approvalManager = new TurnManager(
    db,
    () =>
      makeLink({
        hasPending: () => waiting,
        onPrompt: async (session) => {
          await delay(140)
          waiting = false
          session.onActivity?.()
          session.collect?.push('approved')
          return { stopReason: 'end_turn' }
        },
      }),
  )
  const approved = await approvalManager.prompt(row.id, { text: 'approve' }, false, 50)
  assert.equal(approved.answer, 'approved')

  // 3. Complete silence with no pending question still rejects with error.timeout.
  let cancelled = false
  const completion = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const silentManager = new TurnManager(
    db,
    () =>
      makeLink({
        onPrompt: (_session, signal) => {
          signal?.addEventListener('abort', () => {
            cancelled = true
            completion.reject(new Error('aborted'))
          })
          return completion.promise
        },
      }),
  )
  await assert.rejects(
    silentManager.prompt(row.id, { text: 'hang' }, false, 45),
    (e: { key?: string }) => e.key === 'error.timeout',
  )
  assert.equal(cancelled, false)
  assert(silentManager.busy.has(row.id))
  completion.resolve({ stopReason: 'end_turn' })
  assert.equal(await released.promise, 'silent')
  assert(!silentManager.busy.has(row.id))
})

test('same-ID chunks only join adjacent timeline segments', () => {
  const text = (seq: number, value: string): StoredEvent => ({
    seq,
    sessionUpdate: 'agent_message_chunk',
    messageId: 'm',
    content: { type: 'text', text: value },
  })
  const boundaries: StoredEvent[] = [
    { seq: 2, sessionUpdate: 'plan', entries: [] },
    {
      seq: 2,
      sessionUpdate: 'compaction_update',
      compactionId: 'c',
      status: 'in_progress',
    },
    { seq: 2, sessionUpdate: 'session_message', messageId: 's' },
    {
      seq: 2,
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'thinking' },
    },
  ]
  for (const boundary of boundaries) {
    const { items } = project([
      text(1, 'A'),
      boundary,
      text(3, 'B'),
      text(4, 'C'),
    ])
    assert.deepEqual(
      items.map((i) =>
        i.sessionUpdate === 'agent_message_chunk' ? i.blocks : i.sessionUpdate,
      ),
      [
        [{ type: 'text', text: 'A' }],
        boundary.sessionUpdate,
        [{ type: 'text', text: 'BC' }],
      ],
    )
  }
})

test('native handoff retains the timeline on early close, abort or consumer error', async (t) => {
  const { s, row } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  for (const [turn, mode] of ['close', 'abort', 'throw', 'finish'].entries()) {
    const controller = new AbortController()
    const stream = streamStep(bridge, 'handoff', {
      row: { ...row, session: 'handoff', previous: null },
      turn,
      signal: controller.signal,
      input: [
        {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'hello' }],
        },
      ],
    })
    const saved = () =>
      s.db
        .details('handoff', turn)
        .map((e) =>
          e.sessionUpdate === 'agent_message_chunk' && e.content.type === 'text'
            ? e.content.text
            : '',
        )
        .join('')
    const activity = () =>
      s.db.details('handoff', turn).map((e) => e.sessionUpdate)
    for await (const e of stream) {
      assert.equal(saved(), 'Echo hello')
      if (mode === 'close' && e.type === 'text-delta') break
      if (mode === 'abort' && e.type === 'block-end') {
        controller.abort()
        await assert.rejects(stream.next(), { name: 'AbortError' })
        break
      }
      if (e.type === 'finish') {
        if (mode === 'throw')
          await assert.rejects(stream.throw(new Error('failed')), /failed/)
        break
      }
    }
    assert.equal(saved(), mode === 'finish' ? '' : 'Echo hello')
    assert.equal(activity().filter((kind) => kind === 'turn_changes').length, 1)
  }
})

test('interleaved text and tool turns keep pre-tool commentary in timeline and hand off only the final answer', async (t) => {
  const { s, row } = await fixture(t)
  // Drive streamStep with a synthetic multi-segment prompt:
  // Text1 -> Tool1 -> Text2 -> Tool2 -> Text3 -> usage_update -> end_turn
  const customService = Object.create(s) as Service
  Object.defineProperty(customService, 'prompt', {
    configurable: true,
    value: async (
      _id: string,
      _input: unknown,
      _gw: boolean,
      _timeout: number,
      publish?: (event: Parameters<Service['db']['append']>[1], seq: number) => void,
    ) => {
      const emit = (event: Parameters<Service['db']['append']>[1]) => {
        const seq = s.db.append(row.id, event)
        publish?.(event, seq)
      }
      emit({
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm1',
        content: { type: 'text', text: 'Checking files first.' },
      })
      emit({
        sessionUpdate: 'tool_call',
        toolCallId: 't1',
        kind: 'read',
        title: 'Read a.ts',
        status: 'in_progress',
      })
      emit({
        sessionUpdate: 'tool_call_update',
        toolCallId: 't1',
        status: 'completed',
      })
      emit({
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm1',
        content: { type: 'text', text: 'Now editing a.ts.' },
      })
      emit({
        sessionUpdate: 'tool_call',
        toolCallId: 't2',
        kind: 'edit',
        title: 'Edit a.ts',
        status: 'in_progress',
      })
      emit({
        sessionUpdate: 'tool_call_update',
        toolCallId: 't2',
        status: 'completed',
      })
      emit({
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm1',
        content: { type: 'text', text: 'All ' },
      })
      emit({
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm1',
        content: { type: 'text', text: 'done!' },
      })
      emit({
        sessionUpdate: 'usage_update',
        used: 120,
        size: 1000,
      })
      return {
        answer: 'Checking files first.Now editing a.ts.All done!',
        conversationId: row.id,
        requestId: 'r1',
        stopReason: 'end_turn',
      }
    },
  })
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    customService,
  )
  const events: unknown[] = []
  for await (const ev of streamStep(bridge, 'sess-b2', {
    row: { ...row, session: 'sess-b2', previous: null },
    turn: 11,
    signal: new AbortController().signal,
    input: [
      { source: { kind: 'user' }, content: [{ type: 'text', text: 'fix it' }] },
    ],
  })) {
    events.push(ev)
  }
  // Native assistant-step receives ONLY the final trailing reply after the last tool.
  assert.deepEqual(
    events.map((e) => (e as { type: string }).type),
    ['block-start', 'text-delta', 'text-delta', 'block-end', 'finish'],
  )
  assert.deepEqual(events[3], {
    type: 'block-end',
    index: 0,
    block: { type: 'text', text: 'All done!' },
  })
  // Turn activity retains the exact interleaved pre-tool timeline without duplicating "All done!".
  const details = s.db.details('sess-b2', 11)
  const { items } = project(details)
  assert.deepEqual(
    items.map((i) =>
      i.sessionUpdate === 'agent_message_chunk'
        ? [
            'text',
            i.blocks.map((b) => (b.type === 'text' ? b.text : '')).join(''),
          ]
        : [i.sessionUpdate, 'title' in i ? i.title : undefined],
    ),
    [
      ['text', 'Checking files first.'],
      ['tool_call_update', 'Read a.ts'],
      ['text', 'Now editing a.ts.'],
      ['tool_call_update', 'Edit a.ts'],
      ['usage_update', undefined],
    ],
  )

  // Pure-text turn with no tools trims turn_events completely after handing off to native assistant-step.
  Object.defineProperty(customService, 'prompt', {
    configurable: true,
    value: async (
      _id: string,
      _input: unknown,
      _gw: boolean,
      _timeout: number,
      publish?: (event: Parameters<Service['db']['append']>[1], seq: number) => void,
    ) => {
      const ev = {
        sessionUpdate: 'agent_message_chunk' as const,
        content: { type: 'text' as const, text: 'Just text.' },
      }
      const seq = s.db.append(row.id, ev)
      publish?.(ev, seq)
      return {
        answer: 'Just text.',
        conversationId: row.id,
        requestId: 'r2',
        stopReason: 'end_turn',
      }
    },
  })
  const plain: unknown[] = []
  for await (const ev of streamStep(bridge, 'sess-b2', {
    row: { ...row, session: 'sess-b2', previous: null },
    turn: 12,
    signal: new AbortController().signal,
    input: [{ source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }],
  })) {
    plain.push(ev)
  }
  assert.deepEqual(plain[2], {
    type: 'block-end',
    index: 0,
    block: { type: 'text', text: 'Just text.' },
  })
  assert.deepEqual(s.db.details('sess-b2', 12), [])
})

test('terminal authentication uses the original argv, private IO, cancellation and successful reinitialization', async (t) => {
  const { cwd, a } = await fixture(t)
  const calls: Parameters<TerminalProvider['spawnTerminal']>[0][] = []
  const writes: string[] = []
  let exit = Promise.withResolvers<{ exitCode: number; signal: null }>()
  let terminated = 0
  const s = new Service(cwd, {
    async spawnTerminal(spec) {
      calls.push(spec)
      const output = new PassThrough()
      output.write('TTY ready')
      return {
        output,
        done: exit.promise,
        async terminate() {
          terminated++
        },
        async resize() {},
        async write(data) {
          writes.push(data)
        },
      }
    },
  })
  t.after(() => s.dispose())
  const scope = { agent: a.id, cwd, session: 'owner' }
  const link = await s.link(a.id, cwd).ready
  const notifications: unknown[] = []
  s.db.live.on('frame', (frame) => {
    if (frame.type === 'login') notifications.push(frame)
  })
  const key = link.terminalLoginKey!
  assert.ok(key)
  await assert.rejects(s.call('login', { ...scope, methodId: 'pty' }))
  const login = () =>
    s.call('terminalLogin', { ...scope, key, methodId: 'pty' })
  const cancel = await login()
  await assert.rejects(
    s.call('loginIO', {
      ...scope,
      session: 'other',
      loginId: cancel,
      input: 'not allowed',
    }),
  )
  await s.call('loginIO', { ...scope, loginId: cancel, cancel: true })
  assert.equal(terminated, 1)
  assert.equal(link.closed, false)
  const failed = await login()
  exit.resolve({ exitCode: 1, signal: null })
  await delay(1)
  assert.equal(
    (await s.call('loginIO', { ...scope, loginId: failed })).status,
    'failed',
  )
  assert.equal(link.closed, false)
  exit = Promise.withResolvers()
  const loginId = await login()
  await delay(5)
  assert.deepEqual(calls[2].argv, [a.command, ...a.args, '--fixture-login'])
  assert.equal(calls[2].env.ACP_TEST_LOGIN, 'interactive')
  assert.equal(
    (await s.call('loginIO', { ...scope, loginId, input: 'test' })).output,
    'TTY ready',
  )
  assert.deepEqual(writes, ['test'])
  const beforeExit = notifications.length
  assert(beforeExit > 0)
  exit.resolve({ exitCode: 0, signal: null })
  await delay(1)
  assert(notifications.length > beforeExit)
  for (const frame of notifications)
    assert.deepEqual(frame, { type: 'login', session: 'owner' })
  assert.equal(
    (await s.call('loginIO', { ...scope, loginId })).status,
    'success',
  )
  assert.equal(link.closed, true)
  assert.notEqual(s.link(a.id, cwd).terminalLoginKey, key)
  await assert.rejects(login())
  assert.equal(canLogin('/bin/bash'), false)
  assert.throws(() =>
    loginArgs({ id: 'bad', name: 'bad', env: { NODE_OPTIONS: '--inspect' } }),
  )
})
