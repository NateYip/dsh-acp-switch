import {
  agent,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
} from '@agentclientprotocol/sdk'
import { Readable, Writable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import type {
  AgentContext,
  AvailableCommand,
  SessionUpdate,
  SessionConfigOption,
} from '@agentclientprotocol/sdk'
if (process.argv.includes('--fixture-login')) {
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.env.ACP_TEST_LOGIN !== 'interactive'
  )
    process.exit(1)
  process.stdout.write('Fixture login: enter test')
  const [input] = await once(process.stdin, 'data')
  process.exit(String(input).trim() === 'test' ? 0 : 1)
}
const titles = new Map<string, string>()
const children = new Map<string, string>()
const sessionPrompts = new Map<string, unknown>()
let seenClientInfo: unknown
let seenClientCapabilities: unknown
let advertisedV1 = false
const authStatus = process.env.ACP_TEST_AUTH_STATUS
const caps = {
  loadSession: true,
  sessionCapabilities: {
    list: {},
    close: {},
    delete: {},
    title: {},
    resume: {},
    additionalDirectories: {},
    systemPrompt: process.argv.includes('append-only')
      ? {}
      : { mode: { override: {} } },
  },
  auth: {
    logout: {},
    ...(authStatus ? { status: {} } : {}),
  },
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
  .onRequest('initialize', ({ params }) => {
    const c = params.clientCapabilities
    seenClientInfo = params.clientInfo
    seenClientCapabilities = c
    advertisedV1 = !!(
      c?.plan &&
      c.session?.notices &&
      c.session.compaction &&
      c.subagents
    )
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: 'Mock ACP', title: 'Mock ACP Title', version: '1' },
      agentCapabilities: process.argv.includes('minimal') ? {} : caps,
      authMethods: [
        { id: 'login', name: 'Login' },
        {
          id: 'explicit-agent',
          name: 'Explicit Agent',
          type: 'agent',
        } as unknown as { id: string; name: string },
        ...(c?.auth?.terminal
          ? [
              {
                id: 'pty',
                name: 'Fixture TTY',
                type: 'terminal' as const,
                args: ['--fixture-login'],
                env: { ACP_TEST_LOGIN: 'interactive' },
              },
            ]
          : []),
      ],
    }
  })
  .onRequest('authenticate', async ({ client }) => {
    if (authStatus === 'notification')
      await client.notify('auth/status_update', { state: 'unauthenticated' })
    return {}
  })
  .onRequest('auth/status', () => {
    if (authStatus && authStatus !== 'notification' && authStatus !== 'failed')
      return { state: authStatus }
    throw RequestError.internalError()
  })
  .onRequest('logout', () => ({}))
  .onRequest('session/new', async ({ client, params }) => {
    const sessionId = randomUUID()
    sessionPrompts.set(sessionId, params.systemPrompt ?? null)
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
        title: titles.get(params.cursor || 'remote') ?? '测试历史',
      },
    ],
    nextCursor: params.cursor ? null : 'next',
  }))
  .onRequest('session/set_title', ({ params }) => {
    const title = params.title.trim().replace(/\s+/g, ' ')
    titles.set(params.sessionId, title)
    return { title }
  })
  .onRequest('session/delete', ({ params }) => {
    if (params.sessionId === 'missing-session')
      throw RequestError.resourceNotFound(params.sessionId)
    return {}
  })
  .onRequest('session/close', ({ params }) => {
    if (params.sessionId === 'missing-session')
      throw RequestError.resourceNotFound(params.sessionId)
    return {}
  })
  .onRequest('session/resume', async ({ client, params }) => {
    await commands(client, params.sessionId)
    return config(params.sessionId)
  })
  .onRequest('session/load', async ({ client, params: { sessionId } }) => {
    await commands(client, sessionId)
    if (sessionId === 'titled-remote') {
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'session_info_update',
          title: '旧远端标题',
        },
      })
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'session_info_update',
          title: '远端加载标题',
        },
      })
    }
    if (sessionId === 'replayed-parent') {
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'past-child',
          state: { state: 'running' },
          capabilities: { cancel: {} },
        },
      })
      await client.notify('session/update', {
        sessionId: 'past-child',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'archived' },
        },
      })
    }
    await client.notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'replay' },
      },
    })
    return config(sessionId)
  })
  .onNotification('session/cancel', async ({ client, params }) => {
    const parent = children.get(params.sessionId)
    if (parent)
      await client.notify('session/update', {
        sessionId: parent,
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: params.sessionId,
          state: { state: 'idle', stopReason: 'cancelled' },
        },
      })
    waits.get(params.sessionId)?.()
  })
  .onRequest(
    'session/prompt',
    async ({ client, params: { sessionId, prompt } }) => {
      const send = (update: SessionUpdate) =>
        client.notify('session/update', { sessionId, update })
      const text = prompt[0]?.type === 'text' ? prompt[0].text : ''
      if (text === 'stuck') await new Promise<void>(() => {})
      if (text === 'child-terminal') {
        const child = sessionId + '-worker'
        const cwd = join(process.cwd(), 'worker')
        await send({
          sessionUpdate: 'subagent_update',
          sessionId: child,
          cwd,
          title: '独立工作区',
        })
        const { terminalId } = await client.request('terminal/create', {
          sessionId: child,
          command: process.execPath,
          args: ['-e', 'console.log(process.cwd())'],
        })
        await client.request('terminal/wait_for_exit', {
          sessionId: child,
          terminalId,
        })
        const crossed = await client
          .request('terminal/output', { sessionId, terminalId })
          .then(
            () => true,
            () => false,
          )
        if (crossed) throw Error('Terminal escaped child session')
        await client.request('terminal/release', {
          sessionId: child,
          terminalId,
        })
      }
      if (text === 'revise') {
        await send({ sessionUpdate: 'plan_removed', planId: 'items' })
        await send({
          sessionUpdate: 'plan_update',
          plan: { type: 'markdown', planId: 'notes', content: '修订计划' },
        })
      }
      if (text === 'native-terminal') {
        const { terminalId } = await client.request('terminal/create', {
          sessionId,
          command: process.execPath,
          args: ['-e', 'console.log(121*33)'],
        })
        await send({
          sessionUpdate: 'tool_call',
          toolCallId: 'terminal',
          kind: 'execute',
          title: '演示终端',
          status: 'in_progress',
          content: [{ type: 'terminal', terminalId }],
        })
        await client.request('terminal/wait_for_exit', {
          sessionId,
          terminalId,
        })
        await client.request('terminal/release', { sessionId, terminalId })
        await send({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'terminal',
          status: 'completed',
        })
      }
      if (text === 'features') {
        if (!advertisedV1) throw Error('Missing v1 capabilities')
        await send({
          sessionUpdate: 'notice',
          severity: 'warning',
          title: '测试通知',
          description: '仅在当前会话可见',
        })
        await send({
          sessionUpdate: 'plan_update',
          plan: {
            type: 'items',
            planId: 'items',
            entries: [
              { content: '验证子任务', priority: 'high', status: 'completed' },
            ],
          },
        })
        await send({
          sessionUpdate: 'plan_update',
          plan: {
            type: 'markdown',
            planId: 'notes',
            content: '**检查执行计划**',
          },
        })
        await send({
          sessionUpdate: 'compaction_summary_chunk',
          compactionId: 'summary',
          content: { type: 'text', text: '保留摘要' },
        })
        await send({
          sessionUpdate: 'compaction_update',
          compactionId: 'summary',
          status: 'completed',
        })
        const child = sessionId + '-child'
        children.set(child, sessionId)
        await send({
          sessionUpdate: 'subagent_update',
          sessionId: child,
          title: '检查员',
          capabilities: { cancel: {} },
          state: { state: 'running' },
        })
        const delegated = (update: SessionUpdate) =>
          client.notify('session/update', { sessionId: child, update })
        await delegated({
          sessionUpdate: 'session_message',
          messageId: 'msg',
          senderSessionId: sessionId,
          recipientSessionId: child,
        })
        await delegated({
          sessionUpdate: 'session_message_chunk',
          messageId: 'msg',
          content: { type: 'text', text: '检查文件' },
        })
        await delegated({
          sessionUpdate: 'session_info_update',
          title: '独立标题',
        })
        await delegated({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '子任务内容' },
        })
        await delegated({
          sessionUpdate: 'tool_call',
          toolCallId: 't',
          kind: 'read',
          title: '预览源文件',
          status: 'completed',
          locations: [{ path: '/tmp/demo.txt' }],
          content: [
            {
              type: 'content',
              content: { type: 'text', text: 'read preview' },
            },
          ],
        })
      }
      if (text === 'child-approval') {
        const child = sessionId + '-child'
        children.set(child, sessionId)
        await send({
          sessionUpdate: 'subagent_update',
          sessionId: child,
          title: '检查员',
          capabilities: { cancel: {} },
          state: { state: 'requires_action' },
        })
        const response = await client.request('session/request_permission', {
          sessionId: child,
          toolCall: { toolCallId: 'child-task', title: '检查目录' },
          options: [
            { optionId: 'ok', kind: 'allow_once', name: '同意' },
            { optionId: 'no', kind: 'reject_once', name: '不同意' },
          ],
        })
        await send({
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: '权限结果 ' + response.outcome.outcome,
          },
        })
      }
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
      if (text === 'inspect-session')
        answer = JSON.stringify({
          clientInfo: seenClientInfo,
          clientCapabilities: seenClientCapabilities,
          systemPrompt: sessionPrompts.get(sessionId) ?? null,
        })
      if (text === 'missing-file-and-terminal') {
        const readCode = await client
          .request('fs/read_text_file', {
            sessionId,
            path: join(process.cwd(), 'does-not-exist-404.txt'),
          })
          .then(
            () => 0,
            (e: { code?: number }) => e.code ?? -1,
          )
        const termCode = await client
          .request('terminal/output', {
            sessionId,
            terminalId: 'unknown-terminal',
          })
          .then(
            () => 0,
            (e: { code?: number }) => e.code ?? -1,
          )
        answer = JSON.stringify({ readCode, termCode })
      }
      if (text === 'risky-write') {
        const ok = await client
          .request('fs/write_text_file', {
            sessionId,
            path: join(process.cwd(), '.git/hooks/pre-commit'),
            content: '#!/bin/sh\n',
          })
          .then(
            () => 'written',
            () => 'denied',
          )
        answer = ok
      }
      if (text === 'native-files') {
        const path = join(process.cwd(), 'native.txt')
        const { content } = await client.request('fs/read_text_file', {
          sessionId, path, line: 2, limit: 1,
        })
        const status = await client.request('fs/write_text_file', {
          sessionId, path, content,
        }).then(() => 'written', () => 'denied')
        answer = JSON.stringify({ content, status })
      }
      if (text === 'child-error-mode') {
        const child = sessionId + '-err'
        children.set(child, sessionId)
        await send({
          sessionUpdate: 'subagent_update',
          sessionId: child,
          title: '出错子任务',
          state: { state: 'running' },
        })
        await client.notify('session/update', {
          sessionId: child,
          update: {
            sessionUpdate: 'current_mode_update',
            currentModeId: 'architect',
          },
        })
        await send({
          sessionUpdate: 'subagent_update',
          sessionId: child,
          state: {
            state: 'idle',
            stopReason: 'error',
            error: { code: -32001, message: 'subagent boom' },
          },
        })
        answer = 'child-error-done'
      }
      if (text === 'stream-gate')
        await send({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Streaming before approval.' },
        })
      if (text === 'native-approval')
        answer = JSON.stringify(await client.request('session/request_permission', {
          sessionId,
          toolCall: { toolCallId: 'native', title: '检查构建结果' },
          options: [
            { optionId: 'no', kind: 'reject_once', name: '拒绝' },
            { optionId: 'yes', kind: 'allow_once', name: '允许' },
          ],
        }))
      if (text === 'native-form')
        answer = JSON.stringify(await client.request('elicitation/create', {
          sessionId, mode: 'form', message: '请选择',
          requestedSchema: {
            type: 'object',
            properties: {
              target: { type: 'string', oneOf: [
                { const: 'dev', title: '开发' }, { const: 'prod', title: '生产' },
              ] },
              name: { type: 'string' },
            },
            required: ['target', 'name'],
          },
        }))
      if (text === 'ask' || text === 'stream-gate')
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
