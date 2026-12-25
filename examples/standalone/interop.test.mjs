// Opt-in real CLI integration test. Only the OpenAI-compatible model is scripted.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import test from 'node:test'
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import { Conversation, MemoryJournal } from '@acp-switch/core'
import { prompt } from '@acp-switch/core/acp'
import { openHistoryBridge } from '@acp-switch/core/bridge'

async function localModel(t) {
  const requests = []
  const server = createServer(async (req, res) => {
    if (!req.url.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) raw += chunk
    const { model, messages, tools, stream } = JSON.parse(raw)
    const last = messages.at(-1)
    const tool = tools?.find((t) =>
      t.function.name.endsWith('acp_history_read'),
    )
    const read =
      last.role === 'user' && JSON.stringify(last).includes('LOOKUP') && tool
    const callId = `lookup_${requests.length + 1}`
    requests.push({ messages, tool: tool?.function.name, callId })
    const delta = read
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: 'function',
              function: {
                name: tool.function.name,
                arguments: '{"id":1,"field":"detail"}',
              },
            },
          ],
        }
      : { role: 'assistant', content: `confirmed-${model}` }
    const base = {
      id: `chatcmpl-${requests.length}`,
      created: 1700000000,
      model,
    }
    const finish_reason = read ? 'tool_calls' : 'stop'
    if (!stream) {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [{ index: 0, message: delta, finish_reason }],
        }),
      )
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const choice of [
      { delta, finish_reason: null },
      { delta: {}, finish_reason },
    ]) {
      res.write(
        `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] })}\n\n`,
      )
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests }
}

async function launch(t, name, dir, url, source, sessionId) {
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    XDG_CONFIG_HOME: dir,
    XDG_DATA_HOME: dir,
    XDG_STATE_HOME: dir,
    XDG_CACHE_HOME: dir,
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      model: `local/${name}`,
      small_model: `local/${name}`,
      enabled_providers: ['local'],
      provider: {
        local: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Local',
          options: { baseURL: url, apiKey: 'fixture' },
          models: { [name]: { name } },
        },
      },
    }),
  }
  const history = await openHistoryBridge(source, () => true)
  const child = spawn(process.env.OPENCODE_BIN ?? 'opencode', ['acp'], {
    cwd: dir,
    env,
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const exit = once(child, 'close')
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await history.close()
    if (child.exitCode === null && !child.signalCode) child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    try {
      await exit
    } finally {
      clearTimeout(timer)
    }
  }
  t.after(close)
  t.signal.addEventListener('abort', () => child.kill(), { once: true })
  const replay = []
  let observer = (update) => replay.push(update)
  const conn = client({ name: 'handoff-check' })
    .onNotification('session/update', ({ params }) => observer(params))
    .onRequest('session/request_permission', ({ params }) => {
      const allow =
        (params.toolCall.name ?? params.toolCall.title) ===
          'acp-history_acp_history_read' &&
        params.options.find((option) => option.kind === 'allow_once')
      return {
        outcome: allow
          ? { outcome: 'selected', optionId: allow.optionId }
          : { outcome: 'cancelled' },
      }
    })
    .connect(
      ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
    )
  const request = async (method, params) => {
    try {
      return await conn.agent.request(method, params)
    } catch (error) {
      throw new Error(
        `${name} ${method}: ${error.message} ${stderr.slice(-1200)}`,
      )
    }
  }
  const init = await request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
  })
  t.diagnostic(
    `${name} ${init.agentInfo?.version} load=${init.agentCapabilities?.loadSession}`,
  )
  const options = { cwd: dir, mcpServers: [history.server] }
  if (sessionId) await request('session/load', { ...options, sessionId })
  else sessionId = (await request('session/new', options)).sessionId
  const target = { instance: name, sessionId }
  history.bind(target)
  return {
    close,
    sessionId,
    replay,
    async turn(conversation, text) {
      assert.equal(history.revisionFor(target, source), source.revision())
      const result = await prompt(conversation, {
        target,
        text,
        history,
        send(req, record) {
          observer = record
          return request('session/prompt', req)
        },
      })
      assert.equal(result.stopReason, 'end_turn')
    },
  }
}

test('OpenCode ACP: A → B → restarted A', { timeout: 60000 }, async (t) => {
  const { requests, url } = await localModel(t)
  const source = new MemoryJournal()
  const conversation = new Conversation(source)
  await conversation.run('fixture', async () => ({
    delivered: [
      { speaker: 'Tool', text: 'build failed', detail: 'RAW_FIXTURE_LOG' },
    ],
  }))
  const dir = (name) => {
    const path = mkdtempSync(join(tmpdir(), `agent-${name}-`))
    t.after(() => rmSync(path, { recursive: true, force: true }))
    return path
  }
  const home = dir('first')
  const a = await launch(t, 'first', home, url, source)
  await a.turn(conversation, 'LOOKUP alpha')
  await a.close()
  const b = await launch(t, 'second', dir('second'), url, source)
  await b.turn(conversation, 'LOOKUP beta')
  await b.close()
  const resumed = await launch(t, 'first', home, url, source, a.sessionId)
  assert.ok(JSON.stringify(resumed.replay).includes('confirmed-first'))
  await resumed.turn(conversation, 'LOOKUP gamma')
  await resumed.close()
  for (const [marker, prior] of [
    ['alpha', 'build failed'],
    ['beta', 'confirmed-first'],
    ['gamma', 'confirmed-second'],
  ]) {
    // Title requests carry the same input but intentionally have no tools.
    const index = requests.findIndex(
      ({ messages, tool }) =>
        tool && JSON.stringify(messages.at(-1)).includes(`LOOKUP ${marker}`),
    )
    assert.ok(index >= 0, `missing ${marker}`)
    const { messages, tool, callId } = requests[index]
    assert.ok(tool, `history tool not discovered: ${marker}`)
    const input = JSON.stringify(messages.at(-1))
    assert.ok(input.includes(prior), `missing ${prior}`)
    assert.doesNotMatch(input, /RAW_FIXTURE_LOG/)
    const result = requests
      .find((r) => r.messages.at(-1)?.tool_call_id === callId)
      ?.messages.at(-1)
    assert.equal(result?.role, 'tool')
    assert.match(JSON.stringify(result), /RAW_FIXTURE_LOG/)
  }
  assert.equal(
    conversation.read().entries.filter((e) => e.speaker.startsWith('Tool ('))
      .length,
    0,
  )
})
