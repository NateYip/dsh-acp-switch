import { agent, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { Readable, Writable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import type {
  AgentContext,
  AvailableCommand,
  SessionUpdate,
  SessionConfigOption,
} from '@agentclientprotocol/sdk'
const caps = {
  loadSession: true,
  sessionCapabilities: {
    list: {},
    close: {},
    delete: {},
    resume: {},
    additionalDirectories: {},
  },
  auth: { logout: {} },
  promptCapabilities: { image: true, embeddedContext: true },
  mcpCapabilities: { http: true },
}
const waits = new Map<string, () => void>()
const advertised = [
  {
    name: 'review',
    description: 'Review changes',
    input: { hint: 'Files to review' },
  },
  { name: 'model', description: 'Show agent model' },
]
async function commands(
  client: AgentContext,
  sessionId: string,
  availableCommands: AvailableCommand[] = advertised,
) {
  if (process.argv.includes('minimal')) return
  await client.notify('session/update', {
    sessionId,
    update: { sessionUpdate: 'available_commands_update', availableCommands },
  })
}
const configurations = new Map<string, { model: string; effort?: string }>()
function config(sessionId: string) {
  if (process.argv.includes('minimal')) return {}
  const { model = 'a', effort = 'low' } = configurations.get(sessionId) ?? {}
  const configOptions: Extract<SessionConfigOption, { type: 'select' }>[] = [
    {
      id: 'engine',
      name: 'Model',
      type: 'select',
      category: 'model',
      currentValue: model,
      options: [
        { value: 'a', name: 'Fixture A' },
        { value: 'b', name: 'Fixture B' },
      ],
    },
  ]
  if (model === 'a')
    configOptions.push({
      id: 'depth',
      name: 'Reasoning',
      type: 'select',
      category: 'thought_level',
      currentValue: effort,
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
    })
  return { configOptions }
}
const fixture = agent({ name: 'test' })
  .onRequest('initialize', () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: { name: 'Mock ACP', version: '1' },
    agentCapabilities: process.argv.includes('minimal') ? {} : caps,
    authMethods: [{ id: 'login', name: 'Login' }],
  }))
  .onRequest('authenticate', () => ({}))
  .onRequest('logout', () => ({}))
  .onRequest('session/new', async ({ client }) => {
    const sessionId = randomUUID()
    await commands(client, sessionId)
    return { sessionId, ...config(sessionId) }
  })
  .onRequest(
    'session/set_config_option',
    ({ params: { sessionId, configId, value } }) => {
      const option = config(sessionId).configOptions?.find(
        (o) => o.id === configId,
      )
      if (
        typeof value !== 'string' ||
        !option?.options.some((o) => 'value' in o && o.value === value)
      )
        throw Error('Invalid option')
      configurations.set(
        sessionId,
        configId === 'engine'
          ? { model: value }
          : { model: 'a', effort: value },
      )
      return { configOptions: config(sessionId).configOptions ?? [] }
    },
  )
  .onRequest('session/list', ({ params }) => ({
    sessions: [
      {
        cwd: params.cwd ?? process.cwd(),
        sessionId: params.cursor || 'remote',
        title: '测试历史',
      },
    ],
    nextCursor: params.cursor ? null : 'next',
  }))
  .onRequest('session/delete', () => ({}))
  .onRequest('session/close', () => ({}))
  .onRequest('session/resume', async ({ client, params }) => {
    await commands(client, params.sessionId)
    return config(params.sessionId)
  })
  .onRequest('session/load', async ({ client, params: { sessionId } }) => {
    await commands(client, sessionId)
    await client.notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'replay' },
      },
    })
    return config(sessionId)
  })
  .onNotification('session/cancel', ({ params }) =>
    waits.get(params.sessionId)?.(),
  )
  .onRequest(
    'session/prompt',
    async ({ client, params: { sessionId, prompt } }) => {
      const send = (update: SessionUpdate) =>
        client.notify('session/update', { sessionId, update })
      const text = prompt[0]?.type === 'text' ? prompt[0].text : ''
      if (text === '/review src')
        await commands(client, sessionId, [
          { name: 'summary', description: 'Show review summary' },
        ])
      if (text === '/summary') await commands(client, sessionId, [])
      if (text === 'wait') {
        await new Promise<void>((r) => waits.set(sessionId, r))
        return { stopReason: 'cancelled' }
      }
      await send({
        sessionUpdate: 'tool_call',
        toolCallId: 't',
        title: '读文件',
        kind: 'read',
        status: 'in_progress',
      })
      let answer = 'Echo ' + text
      if (text === 'ask')
        answer = JSON.stringify(
          await client.request('session/request_permission', {
            sessionId,
            toolCall: { toolCallId: 't', title: '读文件' },
            options: [{ optionId: 'ok', name: '允许一次', kind: 'allow_once' }],
          }),
        )
      if (text === 'form')
        answer = JSON.stringify(
          await client.request('elicitation/create', {
            sessionId,
            mode: 'form',
            message: '选择策略',
            requestedSchema: {
              type: 'object',
              properties: { name: { type: 'string', default: 'test' } },
              required: ['name'],
            },
          }),
        )
      if (text === 'url') {
        answer = JSON.stringify(
          await client.request('elicitation/create', {
            sessionId,
            mode: 'url',
            url: 'https://example.org/',
            message: '确认访问',
            elicitationId: 'a',
          }),
        )
        await client.notify('elicitation/complete', { elicitationId: 'a' })
      }
      await send({
        sessionUpdate: 'tool_call_update',
        toolCallId: 't',
        status: 'completed',
        content: [{ type: 'diff', path: 'a.js', oldText: 'a', newText: 'b' }],
      })
      for (const part of [answer.slice(0, 3), answer.slice(3)])
        await send({
          sessionUpdate: 'agent_message_chunk',
          messageId: random,
          content: { type: 'text', text: part },
        })
      return { stopReason: 'end_turn' }
    },
  )
const random = randomUUID()
fixture.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout),
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
)
