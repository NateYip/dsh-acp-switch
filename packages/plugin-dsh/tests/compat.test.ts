import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { NativeBridge } from '../src/host/bridge.js'
import type { Agent } from '../src/host/dsh.js'
import { inject } from '../src/host/index.js'
import { fromDSH } from '../src/host/references.js'
import { localRoot } from '../src/host/session-binding.js'
import type { Rpc } from '../src/shared/contracts.js'
import { createApprovalPublisher } from '../src/ui/adapters/composer-approval.js'
import { channel } from '../src/ui/api/channel.js'
import { t } from '../src/ui/locales/index.js'
import type { UiContext } from '../src/ui/types.js'
import { fakeHost, fixture } from './fixture.js'

function liveAgent(): Agent {
  return {
    id: 'native',
    session: { sessionId: 'native' },
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => ({ provider: 'native', model: 'test' }),
      select() {},
    },
  }
}

test('a multi-root environment never overrides the live local Session directory or grants extra roots', async (t) => {
  const { s, a, cwd } = await fixture(t)
  const live = liveAgent()
  const session = live.id
  const other = join(cwd, '..', 'other-project')
  let remote = false
  const bridge = new NativeBridge(
    fakeHost({
      on() {},
      llm: { registerAdapter() {} },
      agents: new Map([[session, live]]),
      sessionController: {
        resolveAgent: async () => ({ agent: live }),
        prompt: async () => {},
      },
      workingDirectory: {
        host: () => (remote ? { id: 'remote', cwd } : undefined),
        get(current) {
          assert.equal(current, live.session)
          return cwd + '/.'
        },
      },
      get(name) {
        assert.fail(`unexpected dependency on ${name}`)
      },
    }),
    s,
  )
  const params = { session, agent: a.id, cwd: other, manage: true }
  const bound = await bridge.call('bind', params)
  assert.equal(bound?.cwd, cwd)
  const menu = await bridge.call('menu', params)
  assert.equal(menu.cwd, cwd)
  assert(menu.chats?.some((chat) => chat.id === bound?.id))
  assert(menu.chats?.every((chat) => chat.cwd === cwd))
  assert.equal(s.links.size, 1)
  assert.deepEqual(s.db.agent(a.id).additionalDirectories ?? [], [])
  remote = true
  await assert.rejects(bridge.call('menu', params), { key: 'error.localOnly' })
  await assert.rejects(bridge.call('bind', params), { key: 'error.localOnly' })
  await bridge.call('bind', { session })
  assert.equal(bridge.current(session), undefined)
  assert.deepEqual(
    (
      await bridge.call('menu', {
        session: 'unknown',
        agent: a.id,
        manage: true,
      })
    ).chats,
    [],
  )
})

test('a missing default model cannot leave a Session without a native model to restore', async (t) => {
  const { s, a, cwd } = await fixture(t)
  const live = liveAgent()
  live.model.current = () => undefined
  const host = fakeHost({
    on() {},
    llm: { registerAdapter() {} },
    agents: new Map([[live.id, live]]),
    sessionController: {
      resolveAgent: async () => ({ agent: live }),
      prompt: async () => {},
    },
    workingDirectory: { get: () => cwd, host: () => undefined },
  })
  const bridge = new NativeBridge(host, s)
  const params = { session: live.id, agent: a.id }
  await assert.rejects(bridge.call('bind', params), {
    key: 'error.noSelection',
  })
  assert.equal(bridge.current(live.id), undefined)
  const native = { provider: 'native', model: 'default' }
  host.get = fakeHost({
    agentDefaultModel: { currentSelection: () => native },
  }).get
  await bridge.call('bind', params)
  assert.equal(bridge.current(live.id)?.previous, JSON.stringify(native))
})

test('invalid working directories cannot become process.cwd() or a guessed root', () => {
  for (const cwd of ['', 'relative', '/bad\0path']) {
    const ctx = fakeHost({
      workingDirectory: { get: () => cwd, host: () => null },
    })
    assert.throws(() => localRoot(ctx, liveAgent()), {
      key: 'error.missingCwd',
    })
  }
})

test('optional host services do not block text; attachments require a real provider', async () => {
  for (const name of [
    'attachments',
    'tools',
    'agentDefaultModel',
    'subprocess',
  ])
    assert(!inject.includes(name))
  const source = { kind: 'user' }
  const signal = new AbortController().signal
  const ctx = fakeHost({})
  const text = { type: 'text' as const, text: 'hello' }
  assert.deepEqual(await fromDSH(ctx, [{ source, content: [text] }], signal), {
    text: 'hello',
    refs: [],
  })
  const attachment = { name: 'test.png', bytes: 1, mediaType: 'image/png' }
  const image = { type: 'image' as const, attachment }
  const messages = [{ source, content: [image] }]
  await assert.rejects(fromDSH(ctx, messages, signal), {
    key: 'error.dshAttachment',
  })
  await assert.rejects(
    fromDSH(ctx, [{ source, content: [{ type: 'file', attachment }] }], signal),
    { key: 'error.noLocalPath' },
  )
  const withAttachments = fakeHost({
    attachments: {
      readImage: async () => ({ data: Uint8Array.of(1) }),
      fileHostPath: () => undefined,
    },
  })
  assert.equal(
    (await fromDSH(withAttachments, messages, signal)).refs[0].data,
    'AQ==',
  )
})

test('menu hints follow 0.4 local Session and 0.3 projections before the original project', async () => {
  const row = {
    cwd: '/original',
    projectionValues: { workingDirectory: '/listed' },
  }
  const values: { workingDirectory?: string } = {
    workingDirectory: '/projected',
  }
  let live: string | undefined = '/live'
  const sessions: UiContext['sessions'] = {
    list: {
      getSnapshot: () => ({
        byId: { s: row },
        projectionsBySession: { s: { values } },
      }),
    },
    binding: () => ({
      ctx: {},
      session: {
        workingDirectory: () => '/current',
        projections: { faceOf: () => ({ getSnapshot: () => live }) },
      },
    }),
  }
  const hints: (string | undefined)[] = []
  const bus = channel({ sessions } as UiContext, 's', (async (
    method,
    params,
  ) => {
    assert.equal(method, 'menu')
    assert('cwd' in params)
    hints.push(params.cwd)
    return { turns: [], turnVersions: {} }
  }) as Rpc)
  await bus.refresh()
  sessions.binding = () => ({
    ctx: {},
    session: {
      projections: {
        faceOf(key) {
          assert.equal(key, 'workingDirectory')
          return { getSnapshot: () => live }
        },
      },
    },
  })
  await bus.refresh()
  live = undefined
  await bus.refresh()
  sessions.binding = () => undefined
  delete values.workingDirectory
  await bus.refresh()
  sessions.list.getSnapshot = () => ({ byId: { s: { cwd: row.cwd } } })
  await bus.refresh()
  assert.deepEqual(hints, [
    '/current',
    '/live',
    '/projected',
    '/listed',
    '/original',
  ])
})

test('missing client integrations use Cordis lookup, never undeclared direct access', async () => {
  let opened = ''
  const services = new Map<string, unknown>()
  const ctx = new Proxy(
    { get: (key: string) => services.get(key) },
    {
      get(target, name) {
        assert.equal(name, 'get')
        return target.get
      },
    },
  ) as unknown as UiContext
  const bus = channel(ctx, 's', async () => assert.fail('unexpected RPC'))
  assert.equal(createApprovalPublisher(ctx).available, false)
  bus.openFile('a.ts')
  assert.throws(() => bus.directory(), {
    message: t('session.menuUnavailable'),
  })
  await assert.rejects(
    bus.serializeReference(
      {},
      {
        source: 'acp-file',
        ref: 'x',
        clipboardText: 'x',
        offset: 0,
        length: 1,
      },
      new AbortController().signal,
    ),
    { message: t('session.staleAttachment') },
  )
  services.set('sidebarRight', {
    openResource(address: string) {
      opened = address
    },
  })
  bus.openFile('a b.ts')
  assert.equal(opened, 'dsh-resource://file/session/s/a%20b.ts')
})
