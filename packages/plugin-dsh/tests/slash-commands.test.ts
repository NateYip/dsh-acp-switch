import type { Prompt } from '../src/host/dsh.js'
import type { State, Inputs, Occurrence } from '../src/ui/types.js'
import type { CommandBus } from '../src/ui/adapters/slash-commands.js'
import type { FC } from 'react'
import test from 'node:test'
import assert from 'node:assert/strict'
import { NativeBridge } from '../src/host/bridge.js'
import { commandSource } from '../src/ui/adapters/slash-commands.js'
import { fixture, fakeHost } from './fixture.js'

test('commands arrive during new, load and resume; live notifications replace or clear only one list', async (t) => {
  const { s, call, id, cwd, a } = await fixture(t)
  const other = await call('new')
  const state = async (chat: string) =>
    (await call('state', { id: chat })).session
  const names = async (chat: string) =>
    (await state(chat))!.availableCommands.map((c) => c.name)
  assert.deepEqual(await names(id), ['review', 'model'])
  const before = await state(id)
  assert(before)
  assert.equal(before.availableCommands[0].input?.hint, 'Files to review')
  const result = await s.prompt(id, { text: '/review src' })
  assert.equal(result.answer, 'Echo /review src')
  assert.deepEqual(await names(id), ['summary'])
  assert.notEqual((await state(id))!.commandRevision, before.commandRevision)
  assert.equal((await state(id))!.revision, before.revision)
  assert.deepEqual(await names(other.id), ['review', 'model'])
  await s.prompt(id, { text: '/summary' })
  assert.deepEqual(await names(id), [])
  await call('close', { id })
  assert.equal(await state(id), null)
  await call('open', { id, mode: 'resume' })
  assert.deepEqual(await names(id), ['review', 'model'])
  const remote = await call('open', { sid: 'remote', mode: 'load' })
  assert.deepEqual(await names(remote.id), ['review', 'model'])
  s.link(a.id, cwd, false)!.update(remote.sid, {
    sessionUpdate: 'available_commands_update',
    availableCommands: [
      { name: 'bad\ninput', description: 'ignore' },
      { name: 'tools:test', description: 'first', _meta: { private: true } },
      { name: 'tools:test', description: 'second' },
    ],
  })
  assert.deepEqual((await state(remote.id))!.availableCommands, [
    { name: 'tools:test', description: 'first' },
  ])
})

test('native slash selection keeps local commands separate and submits one canonical DSH prompt', async (t) => {
  const { s, a, row, cwd } = await fixture(t)
  const sessionId = 'local'
  const session = { sessionId }
  const live = {
    id: sessionId,
    session,
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => ({ provider: 'dsh', model: 'original' }),
      select() {},
    },
  }
  const prompts: Prompt[] = []
  const bridge = new NativeBridge(
    fakeHost({
      llm: { registerAdapter() {} },
      on() {},
      agents: new Map([[sessionId, live]]),
      workingDirectory: { get: () => cwd, host: () => null },
      sessionController: {
        resolveAgent: async () => ({ agent: live }),
        prompt: async (request) => {
          prompts.push(request)
          return { accepted: true }
        },
      },
    }),
    s,
  )
  await bridge.bind({ session: sessionId, agent: a.id, chat: row.id })
  const signal = new AbortController().signal
  const menu = (data: Inputs['menu'] = {}) =>
    bridge.call('menu', { session: sessionId, ...data }, signal)
  let current: State = { session: sessionId, params: {}, ...(await menu()) }
  let snapshot: { draft: string; occurrences: Occurrence[] } = {
    draft: '',
    occurrences: [],
  }
  const bus: CommandBus = {
    watchCommands: () => () => {},
    get: () => current,
    input: () => ({ state: { getSnapshot: () => snapshot } }),
    serializeReference: async () => '<file>',
    request: (method, data) =>
      bridge.call(method, { session: sessionId, ...data }, signal),
    refresh: async () => {
      current = { ...current, ...(await menu()) }
    },
    update: (changes) => {
      current = { ...current, ...changes }
    },
  }
  const fallback: FC<{ size: number }> = () => null
  const source = commandSource(() => bus, () => fallback)
  const candidates = (query = '', position = 'leading') =>
    source.candidates(session, { query, position, signal })
  const { commandRevision } = current
  assert.equal((await menu({ commandRevision })).availableCommands, undefined)
  assert.deepEqual(await candidates('', 'inline'), [])
  assert.equal((await candidates()).length, 2)
  assert.equal(source.matchSpace(session, '/acp'), undefined)
  assert.equal(await source.matchEnter(session, '/model', signal), undefined)
  const [model] = await candidates('acp:model')
  const { claim } = source.onPick({ session, candidate: model })!
  assert.equal(claim.token, '/acp:model ')
  assert.equal(prompts.length, 0)
  await claim.submit('', null, [])
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionId, sessionId)
  assert.deepEqual(prompts[0].content, [{ type: 'text', text: '/model' }])
  const [review] = await candidates('REVIEW')
  assert.equal(review.hint, 'Files to review')
  assert.match(review.section, /Fixture/)
  const restored = await source.matchClaim(session, '/acp:review', signal)
  assert(restored)
  assert.equal(restored.hint, review.hint)
  const typed = await source.matchEnter(session, '/acp:review src @f', signal)
  const draft = '/acp:review src @f'
  snapshot = {
    draft,
    occurrences: [
      {
        offset: draft.indexOf('@f'),
        length: 2,
        clipboardText: '@f',
        source: 'fixture',
        ref: '@f',
      },
    ],
  }
  const file = { type: 'file' as const, receiptId: 'upload-id' }
  assert(typed)
  await typed.claim.submit('src @f', null, [file])
  assert.deepEqual(prompts[1].content, [
    { type: 'text', text: '/review src <file>' },
    file,
  ])
  snapshot = { draft: '/acp:model ', occurrences: [] }
  s.link(a.id, cwd, false)!.update(row.sid, {
    sessionUpdate: 'available_commands_update',
    availableCommands: [],
  })
  await assert.rejects(claim.submit('', null, []), /指令已变化/)
  await bus.refresh()
  assert.deepEqual(await candidates(), [])
  assert.equal(source.onPick({ session, candidate: review }), undefined)
  await assert.rejects(
    source.matchEnter(session, '/acp:review', signal),
    /未提供/,
  )
  await bridge.bind({ session: sessionId })
  await bus.refresh()
  await assert.rejects(restored.submit('src', null, []), /重新选择/)
  assert.deepEqual(source.lexicon(session), [])
  assert.equal(prompts.length, 2)
})

test('an agent without command advertisements offers no commands', async (t) => {
  const { call, id } = await fixture(t, {}, true)
  assert.deepEqual((await call('state', { id })).session!.availableCommands, [])
})
