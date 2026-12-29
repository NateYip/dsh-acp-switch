import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import { Adapter } from '../src/host/stream-adapter.js'
import type { FileItem } from '../src/shared/events.js'
import type { Channel, State, UiContext } from '../src/ui/types.js'
import { fakeHost, fixture } from './fixture.js'

test('both adapter paths use only selected links for the exact DSH route', async (t) => {
  const { s, a, row, cwd } = await fixture(t)
  const bridge = new NativeBridge(
    fakeHost({ llm: { registerAdapter() {} }, on() {} }),
    s,
  )
  const adapter = new Adapter(bridge)
  const check = async (
    image: boolean,
    provider = 'acp-switch',
    id = 'ACP · Fixture',
  ) => {
    const expected = image ? ['text', 'image'] : ['text']
    const resolved = await adapter.resolveModel(provider, id)
    const prepared = await adapter.prepareCall(provider, id)
    assert.deepEqual(resolved.inputModalities, expected)
    assert.deepEqual(prepared.model.inputModalities, expected)
  }
  await check(false)
  s.db.bind('one', row, null)
  await check(true)
  await check(false, 'other')
  await check(false, 'acp-switch', a.id)
  await check(false, 'acp-switch', 'ACP · Other')

  const other = await s.call('add', {
    name: a.name,
    command: a.command,
    args: a.args,
  })
  const second = await s.call('new', { agent: other.id, cwd })
  s.link(other.id, cwd).caps.promptCapabilities = { audio: true }
  await check(true)
  s.db.bind('two', second, null)
  await check(false)
  s.db.unbind('two')
  await check(true)
  s.link(a.id, cwd).close()
  await check(false)
  assert.equal(s.link(a.id, cwd, false), undefined)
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
