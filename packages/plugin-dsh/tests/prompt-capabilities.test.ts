import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import { Adapter } from '../src/host/stream-adapter.js'
import type { FileItem } from '../src/shared/events.js'
import type { Channel, State, UiContext } from '../src/ui/types.js'
import { fakeHost, fixture } from './fixture.js'

test('both adapter paths use only connected selected links and omit unknown modalities', async (t) => {
  const { s, a, row, cwd } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const adapter = new Adapter(bridge)
  const check = async (
    expected: readonly ('text' | 'image')[] | undefined,
    provider = 'acp-switch',
    id = 'ACP · Fixture',
  ) => {
    const resolved = await adapter.resolveModel(provider, id)
    const prepared = await adapter.prepareCall(provider, id)
    assert.deepEqual(resolved.inputModalities, expected)
    assert.deepEqual(prepared.model.inputModalities, expected)
  }
  await check(undefined)
  s.db.bind('one', row, null)
  await check(['text', 'image'])
  await check(undefined, 'other')
  await check(undefined, 'acp-switch', a.id)
  await check(undefined, 'acp-switch', 'ACP · Other')

  const other = await s.call('add', {
    name: a.name,
    command: a.command,
    args: a.args,
  })
  const second = await s.call('new', { agent: other.id, cwd })
  s.link(other.id, cwd).caps.promptCapabilities = { audio: true }
  await check(['text', 'image'])
  s.db.bind('two', second, null)
  await check(['text'])
  // A closed/idle link in another session must not poison an active image-capable route.
  s.link(other.id, cwd).close()
  await check(['text', 'image'])
  s.db.unbind('two')
  await check(['text', 'image'])
  // When all links are closed/standby, omit inputModalities rather than falsely claiming text-only.
  s.link(a.id, cwd).close()
  await check(undefined)
  assert.equal(s.link(a.id, cwd, false), undefined)
})

test('bind updates selected route before model.select queries inputModalities', async (t) => {
  const { s, a, cwd } = await fixture(t)
  let adapter: Adapter
  const pending: Promise<readonly ('text' | 'image')[] | undefined>[] = []
  const session = 'one'
  const owner = {
    id: session,
    session: { deriveMessages: () => [] },
    status: 'idle' as const,
    inbox: { nextStep: [], nextTurn: [] },
    model: {
      current: () => ({ provider: 'native', model: 'default' }),
      select(selection: { provider: string; model: string }) {
        pending.push(
          adapter
            .resolveModel(selection.provider, selection.model)
            .then((info) => info.inputModalities),
        )
      },
    },
  }
  const bridge = new NativeBridge(
    fakeHost({
      agents: new Map([[session, owner]]),
      sessionController: {
        resolveAgent: async () => ({ agent: owner }),
        prompt: async () => undefined,
      },
      workingDirectory: { host: () => null, get: () => cwd },
      llm: { registerAdapter() {} },
      on() {},
    }),
    s,
  )
  adapter = new Adapter(bridge)
  await bridge.bind({ session, agent: a.id, fresh: true })
  assert.deepEqual(await Promise.all(pending), [['text', 'image']])
})

async function fileSource(bus: Channel) {
  // The DSH client supplies React and the icons. Exercise the real registered
  // source in Node without loading a renderer.
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (
        id === 'react' ||
        id === '@deepseek-ai/dsh-client-ui-primitives/client'
      )
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export default {};export const IconAgentPresetOutlineRegular=0,IconAgentsOutlineRegular=0',
        }
      return next(id, context)
    },
  })
  try {
    const { registerSources } =
      await import('../src/ui/components/references.js')
    type Source = Parameters<UiContext['inputTriggers']['registerSource']>[0]
    const sources: Source[] = []
    registerSources(
      {
        effect: (setup: () => void) => setup(),
        inputTriggers: {
          registerSource(source: Source) {
            sources.push(source)
            return () => {}
          },
        },
      } as unknown as UiContext,
      () => bus,
    )
    return sources.find((source) => source.trigger === '@')!
  } finally {
    hooks.deregister()
  }
}

test('@ uses selected capabilities even while inspecting another agent', async (t) => {
  const { s, a, row, cwd } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const session = 'one'
  s.db.bind(session, row, null)
  const other = await s.call('add', {
    name: 'Other',
    command: a.command,
    args: a.args,
  })
  const inspected = await s.link(other.id, cwd).ready
  inspected.caps.promptCapabilities = { audio: true }
  const menu = () =>
    bridge.call('menu', { session, manage: true, agent: other.id })
  let state: State = { session, params: {}, ...(await menu()) }
  assert.equal(state.info?.agentCapabilities?.promptCapabilities?.audio, true)
  const files: FileItem[] = [
    { name: 'dir', path: '/dir/', directory: true },
    { name: 'a.md', path: '/a.md', kind: 'text' },
    { name: 'b.png', path: '/b.png', kind: 'image' },
    { name: 'c.wav', path: '/c.wav', kind: 'audio' },
  ]
  const source = await fileSource({
    get: () => state,
    request: async () => files,
  } as unknown as Channel)
  const scope = { sessionId: session }
  const signal = new AbortController().signal
  const candidates = (query = '') =>
    source.candidates(scope, { query, signal, position: 'inline' })
  const initial = await candidates()
  assert.deepEqual(
    initial.map((c) => c.name),
    ['dir/', 'a.md', 'b.png'],
  )
  assert.deepEqual(
    (await candidates('#L2-4')).map((c) => c.name),
    ['a.md#L2-4'],
  )

  const link = s.link(a.id, cwd)
  link.caps.promptCapabilities = { audio: true }
  state = { ...state, ...(await menu()) }
  assert.equal(
    source.onPick({ session: scope, candidate: initial[2] }),
    undefined,
  )
  assert.deepEqual(
    (await candidates()).map((c) => c.name),
    ['dir/', 'a.md', 'c.wav'],
  )
  await assert.rejects(
    s.prompt(row.id, {
      text: '@img',
      refs: [{ token: '@img', name: 'b.png', kind: 'image', data: 'YQ==' }],
    }),
    /image/,
  )
  link.close()
  state = { ...state, ...(await menu()) }
  assert.equal(state.selectedPromptCapabilities, null)
  assert.deepEqual(
    (await candidates()).map((c) => c.name),
    ['dir/', 'a.md'],
  )
  const pending = candidates()
  state = { ...state, selected: null }
  assert.deepEqual(await pending, [])
})
