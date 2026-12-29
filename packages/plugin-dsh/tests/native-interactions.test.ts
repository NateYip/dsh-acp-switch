import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { PassThrough } from 'node:stream'
import type { FsTargetKey } from '@deepseek-ai/dsh-fs'
import type {
  ApprovalOutcome,
  ApprovalRequest,
} from '@deepseek-ai/dsh-user-approval'
import { Interactions } from '../src/core/interaction.js'
import { Service } from '../src/core/service.js'
import type { Agent, OptionalServices } from '../src/host/dsh.js'
import { NativeBridge } from '../src/host/bridge.js'
import { nativeInteractions } from '../src/host/native-interactions.js'
import { streamStep } from '../src/host/stream-adapter.js'
import type { VisibleQuestion } from '../src/shared/events.js'
import { fakeHost, fixture } from './fixture.js'

function host(services: Partial<OptionalServices>, cwd = '/tmp') {
  const owner: Agent = {
    id: 'conversation',
    session: { header: { origin: 'root' } },
    status: 'running',
    inbox: { nextTurn: [], nextStep: [] },
    model: { current: () => undefined, select() {} },
  }
  const ctx = fakeHost({
    agents: new Map([[owner.id, owner]]),
    workingDirectory: { get: () => cwd, host: () => null },
    on() {},
    llm: { registerAdapter() {} },
    ...services,
  })
  return { owner, ctx }
}

test(
  'DSH turn routes real stdio approvals, child requests, local requests and forms to the live owner',
  { timeout: 15000 },
  async (t) => {
    const { s, row, cwd } = await fixture(t)
    const requests: ApprovalRequest[] = []
    const first = Promise.withResolvers<ApprovalOutcome>()
    const started = Promise.withResolvers<void>()
    let askOwner: unknown
    const { ctx, owner } = host(
      {
        approval: {
          async request(req) {
            requests.push(req)
            started.resolve()
            return requests.length === 1 ? first.promise : 'rejected'
          },
        },
        userQuestions: {
          async ask(req) {
            askOwner = req.agent
            return {
              answers: [
                { id: 'name', selected: [], custom: 'sample' },
                { id: 'target', selected: ['开发'] },
              ],
            }
          },
        },
      },
      cwd,
    )
    const session = owner.id
    s.db.bind(session, row, null)
    const bridge = new NativeBridge(ctx, s, () => false)
    let turn = 0
    async function run(text: string) {
      let output = ''
      for await (const ev of streamStep(bridge, session, {
        row: { ...row, session, previous: null },
        turn: ++turn,
        input: [
          { source: { kind: 'user' }, content: [{ type: 'text', text }] },
        ],
        signal: new AbortController().signal,
      }))
        if (ev.type === 'text-delta') output += ev.text
      return output
    }
    const response = run('native-approval')
    await started.promise
    const link = s.link(row.agent, cwd, false)!
    assert.equal(link.hasPendingQuestion(row.sid), true)
    assert.equal(requests[0].agent, owner)
    assert.match(requests[0].displayReason!.zh, /检查构建结果/)
    assert.deepEqual(link.questions.items(), [])
    const [request] = link.questions.pending.keys()
    await assert.rejects(s.call('answer', { request, optionId: 'yes' }))
    first.resolve('allowed-once')
    assert.equal(JSON.parse(await response).outcome.optionId, 'yes')
    assert.equal(
      JSON.parse(await run('native-approval')).outcome.optionId,
      'no',
    )
    await run('child-approval')
    assert.ok(
      s.db
        .history(row.id)
        .some(
          (event) =>
            event.sessionUpdate === 'agent_message_chunk' &&
            event.content.type === 'text' &&
            event.content.text === '权限结果 selected',
        ),
    )
    assert.match(requests[2].displayReason!.zh, /检查员/)
    assert.equal(await run('risky-write'), 'denied')
    assert.match(requests[3].displayReason!.zh, /敏感配置/)
    assert.equal(requests[3].reason, undefined)
    assert.deepEqual(JSON.parse(await run('native-form')), {
      action: 'accept',
      content: { name: 'sample', target: 'dev' },
    })
    assert.equal(askOwner, owner)
    assert.equal(link.sessions.get(row.sid)?.access, undefined)
    assert.equal(link.questions.pending.size, 0)
  },
)

test(
  'legacy disabled agents negotiate DSH file and terminal capabilities and still require individual approvals',
  { timeout: 15000 },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'acp-legacy-'))
    const legacy = {
      id: 'legacy',
      name: 'Legacy',
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), resolve('tests/agent.ts')],
      localTools: false,
    }
    writeFileSync(join(cwd, 'agents.json'), JSON.stringify([legacy]))
    const s = new Service(cwd)
    t.after(() => s.dispose())
    assert.equal('localTools' in s.db.agent(legacy.id), false)
    const policy = { mode: 'read-only' as const, workspaceRoot: cwd }
    const approvals: string[] = []
    let writeAttempts = 0,
      stops = 0
    const { ctx, owner } = host(
      {
        approval: {
          async request(req) {
            approvals.push(req.toolName)
            return 'allowed-once'
          },
        },
        sandboxPolicy: {
          resolve(req) {
            assert.equal(req?.session, owner.session)
            return policy
          },
        },
        fs: {
          processPathFromHostPath: (path) => path,
          async resolve(path) {
            return { targetKey: path as FsTargetKey, displayPath: path }
          },
          async readBytes(target, signal, limit) {
            assert.match(target.displayPath, /native\.txt$/)
            assert.equal(signal?.aborted, false)
            assert.equal(limit, 1024 ** 2)
            return Buffer.from('one\n二\nthree\n')
          },
          async writeText(_target, content, _intent, _signal, actual) {
            assert.equal(actual, policy)
            assert.equal(content, '二')
            writeAttempts++
            throw Error('read-only')
          },
        },
        subprocess: {
          async spawnTerminal() {
            throw Error('unexpected PTY')
          },
          spawn(spec) {
            assert.equal(spec.cwd, cwd)
            assert.deepEqual(spec.argv.slice(1), ['-e', 'console.log(121*33)'])
            assert.equal(spec.env?.USER, undefined)
            const stdout = new PassThrough()
            const done = Promise.withResolvers<{
              exitCode: number
              signal: null
            }>()
            setImmediate(() => {
              stdout.end('DSH process output')
              done.resolve({ exitCode: 0, signal: null })
            })
            return {
              stdout,
              stderr: new PassThrough(),
              stdin: undefined,
              control: undefined,
              collected: {},
              done: done.promise,
              terminate() {
                stops++
              },
              async waitForExit() {
                return true
              },
            }
          },
        },
      },
      cwd,
    )
    const bridge = new NativeBridge(ctx, s)
    const row = await s.call('new', { agent: legacy.id, cwd })
    s.db.bind(owner.id, row, null)
    const run = async (turn: number, text: string) => {
      let result = ''
      for await (const event of streamStep(bridge, owner.id, {
        row: { ...row, session: owner.id, previous: null },
        turn,
        input: [
          { source: { kind: 'user' }, content: [{ type: 'text', text }] },
        ],
        signal: new AbortController().signal,
      }))
        if (event.type === 'text-delta') result += event.text
      return result
    }
    const { clientCapabilities } = JSON.parse(await run(1, 'inspect-session'))
    assert.equal(clientCapabilities.fs.readTextFile, true)
    assert.equal(clientCapabilities.fs.writeTextFile, true)
    assert.equal(clientCapabilities.terminal, true)
    assert.deepEqual(JSON.parse(await run(2, 'native-files')), {
      content: '二',
      status: 'denied',
    })
    assert.equal(writeAttempts, 1)
    await run(3, 'native-terminal')
    assert.deepEqual(approvals, [
      'acp:fs/read_text_file',
      'acp:fs/write_text_file',
      'acp:terminal/create',
    ])
    assert.equal(stops, 1)
    assert.ok(
      s.db
        .history(row.id)
        .some(
          (event) =>
            event.sessionUpdate === 'terminal' &&
            event.output === 'DSH process output',
        ),
    )
    // No active DSH turn: an ACP request must not fall through to Node I/O.
    assert.equal(
      (await s.prompt(row.id, { text: 'risky-write' })).answer,
      'denied',
    )
    assert.equal(writeAttempts, 1)
  },
)

test('a DSH sign-in PTY alone advertises neither file access nor ACP terminals', async (t) => {
  const { s, a, cwd, call } = await fixture(t)
  s.link(a.id, cwd).close()
  const { ctx } = host(
    {
      subprocess: {
        async spawnTerminal() {
          throw Error('unexpected PTY')
        },
      },
    },
    cwd,
  )
  new NativeBridge(ctx, s)
  const { id } = await call('new')
  const { answer } = await s.prompt(id, { text: 'inspect-session' })
  const { clientCapabilities } = JSON.parse(answer)
  assert.equal(clientCapabilities.fs.readTextFile, false)
  assert.equal(clientCapabilities.fs.writeTextFile, false)
  assert.equal(clientCapabilities.terminal, false)
})

function permission(): Extract<VisibleQuestion, { kind: 'permission' }> {
  return {
    id: 'question',
    agent: 'A',
    cwd: '/tmp',
    kind: 'permission',
    params: {
      sessionId: 's',
      toolCall: { toolCallId: 't', title: 'Read' },
      options: [
        { kind: 'reject_once', optionId: 'deny', name: 'Allow' },
        { kind: 'allow_once', optionId: 'ok', name: 'Reject' },
      ],
    },
  }
}

test('four-way requests use blocking approval intent, never a generic question or a guessed option', async () => {
  const q = permission()
  q.params.options.push(
    { kind: 'allow_always', optionId: 'save', name: 'Always' },
    { kind: 'reject_always', optionId: 'never', name: 'Never' },
  )
  let result = 'allow_always'
  let asks = 0
  const { ctx, owner } = host({
    userQuestions: {
      async ask(req) {
        asks++
        assert.equal(req.wait, undefined)
        assert.equal(req.timeoutMs, undefined)
        assert.equal(req.questions[0].intent?.kind, 'approval')
        return { answers: [{ id: q.id, selected: [result] }] }
      },
    },
  })
  const signal = new AbortController().signal
  const route = nativeInteractions(ctx, owner, signal, () => true, false)
  assert.deepEqual(await route(q, signal), { optionId: 'save' })
  result = 'reject_always'
  assert.deepEqual(await route(q, signal), { optionId: 'never' })
  result = 'ok'
  assert.deepEqual(await route(q, signal), { action: 'cancel' })
  const denied = host({
    approval: {
      config: { policy: 'never' },
      async request() {
        throw Error()
      },
    },
    userQuestions: ctx.get?.('userQuestions'),
  })
  assert.deepEqual(
    await nativeInteractions(
      denied.ctx,
      denied.owner,
      signal,
      () => true,
      false,
    )(q, signal),
    { action: 'cancel' },
  )
  q.params.options.pop()
  assert.equal(route(q, signal), undefined)
  assert.equal(asks, 3)
})

test('native failures, cancellation and stale bindings do not re-prompt or grant permission', async () => {
  const q = permission()
  const decision = Promise.withResolvers<ApprovalOutcome>()
  let signal: AbortSignal | undefined
  let live = true
  const { ctx, owner } = host({
    approval: {
      async request(req) {
        signal = req.signal
        return decision.promise
      },
    },
  })
  const route = nativeInteractions(
    ctx,
    owner,
    new AbortController().signal,
    () => live,
    false,
  )
  const pending = new Interactions(undefined, (item, s) =>
    route({ ...item, agent: 'A', cwd: '/tmp' }, s),
  )
  const first = pending.ask('permission', q.params)
  pending.cancel('s')
  assert.ok(signal?.aborted)
  assert.equal((await first).outcome.outcome, 'cancelled')
  const second = pending.ask('permission', q.params)
  live = false
  decision.resolve('allowed-once')
  assert.equal((await second).outcome.outcome, 'cancelled')
  assert.equal(pending.pending.size, 0)
  for (const request of [
    async () => 'unavailable' as const,
    async () => {
      throw Error('no turn')
    },
  ]) {
    const h = host({ approval: { request } })
    const handle = nativeInteractions(
      h.ctx,
      h.owner,
      new AbortController().signal,
      () => true,
      false,
    )
    const queue = new Interactions(undefined, (_, signal) => handle(q, signal))
    assert.equal(
      (await queue.ask('permission', q.params)).outcome.outcome,
      'cancelled',
    )
    assert.deepEqual(queue.items(), [])
  }
})

test('native form answers are mapped by field and label; constrained fields and URLs retain ACP controls', async () => {
  const { ctx, owner } = host({
    userQuestions: {
      async ask() {
        return {
          answers: [
            { id: 'flag', selected: ['否'] },
            { id: 'targets', selected: ['One', 'Two'] },
          ],
        }
      },
    },
  })
  const signal = new AbortController().signal
  const route = nativeInteractions(ctx, owner, signal, () => true, false)
  const q: VisibleQuestion = {
    kind: 'elicitation',
    agent: 'A',
    cwd: '/tmp',
    id: 'q',
    params: {
      sessionId: 's',
      mode: 'form',
      message: 'Choose',
      requestedSchema: {
        properties: {
          flag: { type: 'boolean' },
          targets: {
            type: 'array',
            items: {
              anyOf: [
                { title: 'One', const: '1' },
                { title: 'Two', const: '2' },
              ],
            },
          },
        },
      },
    },
  }
  const reply = await route(q, signal)
  assert.equal(reply?.content?.flag, false)
  assert.deepEqual(reply?.content?.targets, ['1', '2'])
  if (q.params.mode !== 'form') throw Error()
  q.params.requestedSchema.properties.flag.default = false
  assert.equal(route(q, signal), undefined)
  assert.equal(
    route(
      {
        ...q,
        params: {
          mode: 'url',
          message: 'Open',
          url: 'https://example.org',
          elicitationId: 'x',
        },
      },
      signal,
    ),
    undefined,
  )
})
