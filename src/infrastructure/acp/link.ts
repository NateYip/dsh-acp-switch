import type * as acp from '@agentclientprotocol/sdk'
import type { ChildProcess } from 'node:child_process'
import type { Storage } from '../storage/index.js'
import type { Agent } from '../../shared/schemas.js'
import type {
  Event,
  ActiveConfig,
  Chat,
  Publish,
  Config,
} from '../../shared/events.js'
import type { Payload } from '../../shared/contracts.js'
import pkg from '../../../package.json' with { type: 'json' }

type LiveSession = ActiveConfig & { publish?: Publish; collect?: string[] }
type Replay = Partial<ActiveConfig> & { capture: boolean; events: Event[] }
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { delimiter, dirname, isAbsolute, basename, join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { searchPaths } from '../discovery.js'
import { Readable, Writable } from 'node:stream'
import { check } from '../../shared/check.js'
import { choices } from '../../shared/model-options.js'
import { Interactions } from '../../core/interaction.js'
import { LocalTools } from './local-tools.js'

// Only the live command list is authoritative. Never restore command
// availability from chat history, or send an agent's opaque _meta to the UI.
function commandList(items: acp.AvailableCommand[]): acp.AvailableCommand[] {
  const seen = new Set<string>()
  const list = []
  for (const item of items) {
    const name = item.name.replace(/^\//, '')
    if (
      !name ||
      name.startsWith('/') ||
      /[\s\p{Cc}\p{Bidi_Control}]/u.test(name) ||
      seen.has(name)
    )
      continue
    seen.add(name)
    list.push({
      name,
      description: item.description,
      ...(item.input ? { input: { hint: item.input.hint } } : {}),
    })
  }
  return list
}

export class Link {
  active = new Map<string, string>()
  questions = new Interactions()
  tools = new LocalTools(this)
  sessions = new Map<string, LiveSession>()
  replay = new Map<string, Replay>()
  creating = 0
  earlyCommands = new Map<string, acp.AvailableCommand[]>()
  closed = false
  ready: Promise<this>
  proc?: ChildProcess
  conn!: acp.ClientConnection
  info!: acp.InitializeResponse
  caps: acp.AgentCapabilities = {}
  sc: acp.SessionCapabilities = {}
  auth?: acp.AuthStatusResponse
  notice?: string
  constructor(
    private db: Storage,
    readonly agent: Agent,
    readonly cwd: string,
    private onClose: () => void,
  ) {
    this.ready = this.start().catch((e) => {
      this.close()
      throw e
    })
  }
  private async start(): Promise<this> {
    const env = await this.db.environment(this.agent)
    const a = this.agent
    const launcher =
      a.registryId && ['npx', 'uvx'].includes(basename(a.command))
    // A GUI process may not inherit the shell's Node installation. Keep an
    // explicitly configured PATH, and don't resolve npx via the project's .bin.
    if (!Object.hasOwn(a.env, 'PATH') && !a.secrets.includes('PATH')) {
      const dirs = await searchPaths(undefined, env.PATH)
      if (a.registryId && isAbsolute(a.command))
        dirs.unshift(dirname(a.command))
      env.PATH = [...new Set(dirs)].join(delimiter)
    }
    const cwd = launcher ? join(this.db.dir, 'launchers', a.id) : this.cwd
    if (launcher) await mkdir(cwd, { recursive: true, mode: 0o700 })
    check(!this.closed, '连接已关闭')
    const proc = (this.proc = spawn(this.agent.command, this.agent.args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    }))
    proc.stdin.on('error', () => this.close())
    proc.once('error', () => this.close())
    proc.once('exit', () => this.close())
    const app = client({ name: 'dsh-acp-switch' })
      .onNotification('auth/status_update', ({ params }) => {
        this.auth = params
      })
      .onNotification('session/update', ({ params }) =>
        this.update(params.sessionId, params.update),
      )
      .onNotification(
        'elicitation/complete',
        ({ params: { elicitationId: id } }) => {
          const { urls } = this.questions
          if (!urls.has(id)) return
          const sid = urls.get(id)
          urls.delete(id)
          this.notice = '外部交互已完成'
          if (sid)
            this.update(sid, {
              sessionUpdate: 'notice',
              message: '外部交互已完成',
            })
        },
      )
      .onRequest('session/request_permission', ({ params, signal }) =>
        this.questions.ask('permission', params, signal),
      )
      .onRequest('elicitation/create', ({ params, signal }) =>
        this.questions.ask('elicitation', params, signal),
      )
    const caps: acp.ClientCapabilities = {
      elicitation: { form: {}, url: {} },
      session: { configOptions: { boolean: {} } },
    }
    if (this.agent.localTools) {
      caps.fs = { readTextFile: true, writeTextFile: true }
      caps.terminal = true
      this.tools.register(app)
    }
    this.conn = app.connect(
      ndJsonStream(
        Writable.toWeb(proc.stdin),
        Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>,
        {
          maxMessageBytes: 64 * 1024 ** 2,
        },
      ),
    )
    this.conn.closed.then(
      () => this.close(),
      () => this.close(),
    )
    try {
      this.info = await this.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: caps,
          clientInfo: { name: 'dsh-acp-switch', version: pkg.version },
        },
        launcher ? 120000 : 20000,
      )
    } catch {
      throw new Error(
        launcher
          ? 'ACP 启动失败，请检查网络、包管理器和软件包版本'
          : 'ACP 握手失败，请检查工作目录、命令、参数和可执行文件路径',
      )
    }
    check(this.info.protocolVersion === PROTOCOL_VERSION, '协议版本不兼容')
    this.caps = this.info.agentCapabilities ?? {}
    this.sc = this.caps.sessionCapabilities ?? {}
    void this.refreshAuth()
    return this
  }
  async refreshAuth() {
    if (!this.caps?.auth?.status) return
    const prior = this.auth
    const next = await this.request('auth/status', {}, 8000).catch(() => null)
    if (next && this.auth === prior && !this.closed) this.auth = next
  }
  request<K extends acp.AgentRequestMethod>(
    method: K,
    params: acp.AgentRequestParamsByMethod[K],
    ms = 300000,
  ): Promise<acp.AgentRequestResponsesByMethod[K]> {
    return this.conn.agent.request(method, params, {
      cancellationSignal: AbortSignal.timeout(ms),
      stopWaitingOnCancel: true,
    })
  }
  async configure(
    sessionId: string,
    { revision, modeId, configId, value }: Payload<'config'>,
  ) {
    const state = this.sessions.get(sessionId)
    check(state && !this.closed, '请重新连接此 Agent')
    check(state.revision === revision, 'Agent 配置已变化，请重新选择')
    if (modeId != null) {
      check(
        state.modes && state.modes.availableModes.some((m) => m.id === modeId),
        '此模式不可用',
      )
      if (state.modes.currentModeId === modeId) return
      await this.request('session/set_mode', { sessionId, modeId })
      state.modes.currentModeId = modeId
    } else {
      const option = state.configOptions?.find((o) => o.id === configId)
      check(
        configId &&
          option &&
          value !== undefined &&
          choices(option).some((x) => x.value === value),
        'Agent 不支持此选项',
      )
      if (option.currentValue === value) return
      const result = await this.request('session/set_config_option', {
        sessionId,
        configId,
        ...(typeof value === 'boolean'
          ? { type: 'boolean' as const, value }
          : { value }),
      })
      // Changing model can also remove or reset the reasoning control.
      check(Array.isArray(result.configOptions), 'Agent 未返回有效的会话配置')
      state.configOptions = result.configOptions
    }
    state.revision = randomUUID()
  }
  update(sid: string, event: Event) {
    if (this.closed) return
    const replay = this.replay.get(sid)
    if (event.sessionUpdate === 'available_commands_update') {
      const list = commandList(event.availableCommands)
      const state = replay ?? this.sessions.get(sid)
      if (state) {
        if (JSON.stringify(state.availableCommands) !== JSON.stringify(list)) {
          state.availableCommands = list
          state.commandRevision = randomUUID()
        }
      } else if (
        this.creating &&
        (this.earlyCommands.has(sid) || this.earlyCommands.size < this.creating)
      ) {
        // Some agents notify before session/new has returned the sessionId.
        this.earlyCommands.set(sid, list)
      }
      return
    }
    if (replay) {
      if (event.sessionUpdate === 'config_option_update')
        replay.configOptions = event.configOptions
      if (replay.capture || event.sessionUpdate === 'session_info_update')
        replay.events.push(event)
      return
    }
    const id = this.active.get(sid)
    if (!id) return
    const s = this.sessions.get(sid)!
    if (event.sessionUpdate === 'config_option_update') {
      s.configOptions = event.configOptions
      s.revision = randomUUID()
    }
    if (event.sessionUpdate === 'current_mode_update' && s.modes) {
      s.modes.currentModeId = event.currentModeId
      s.revision = randomUUID()
    }
    const seq = this.db.append(id, event)
    s.publish?.(event, seq)
    if (
      event.sessionUpdate === 'agent_message_chunk' &&
      event.content.type === 'text' &&
      s.collect
    )
      s.collect.push(event.content.text)
  }
  options() {
    const { mcpServers, additionalDirectories } = this.agent
    for (const m of mcpServers)
      if ('type' in m)
        check(this.caps.mcpCapabilities?.[m.type], 'Agent 不支持 MCP ' + m.type)
    if (additionalDirectories.length)
      check(this.sc.additionalDirectories, 'Agent 不支持附加目录')
    return {
      cwd: this.cwd,
      mcpServers,
      ...(additionalDirectories.length ? { additionalDirectories } : {}),
    }
  }
  async open(
    row?: Chat | null,
    mode: 'auto' | 'resume' | 'load' = 'auto',
    external?: string,
  ) {
    const sid = row?.sid ?? external
    if (sid && this.active.has(sid)) return this.db.get(this.active.get(sid)!)
    const options = this.options()
    let result: Pick<Config, 'configOptions' | 'modes'>
    let availableCommands: acp.AvailableCommand[] | undefined
    if (sid) {
      check(!this.replay.has(sid), '会话正在恢复')
      if (mode === 'auto')
        mode =
          row && this.sc.resume
            ? 'resume'
            : this.caps.loadSession
              ? 'load'
              : 'resume'
      check(
        mode === 'load'
          ? this.caps.loadSession
          : mode === 'resume' && this.sc.resume,
        'Agent 无法恢复此会话，请新建对话',
      )
      const replay: Replay = { capture: mode === 'load', events: [] }
      this.replay.set(sid, replay)
      try {
        result = await this.request(
          mode === 'load' ? 'session/load' : 'session/resume',
          {
            sessionId: sid,
            ...options,
          },
        )
        result.configOptions ??= replay.configOptions
        availableCommands = replay.availableCommands
        row ??= this.db.create(this.agent.id, this.cwd, sid)
        this.db.restore(row.id, replay.events, replay.capture)
      } finally {
        this.replay.delete(sid)
      }
    } else {
      this.creating++
      try {
        const created = await this.request('session/new', options)
        check(created.sessionId, 'Agent 未返回 sessionId')
        result = created
        row = this.db.create(this.agent.id, this.cwd, created.sessionId)
        availableCommands = this.earlyCommands.get(created.sessionId)
        this.earlyCommands.delete(created.sessionId)
      } finally {
        this.creating--
        if (!this.creating) this.earlyCommands.clear()
      }
    }
    this.active.set(row.sid, row.id)
    this.sessions.set(row.sid, {
      revision: randomUUID(),
      availableCommands: availableCommands ?? [],
      commandRevision: randomUUID(),
      configOptions: result.configOptions,
      modes: result.modes,
    })
    this.db.touch(row.id)
    return row
  }
  async end(sid: string) {
    if (!this.active.has(sid)) return
    if (this.sc.close) await this.request('session/close', { sessionId: sid })
    this.questions.cancel(sid)
    this.tools.close(sid)
    this.active.delete(sid)
    this.sessions.delete(sid)
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.questions.cancel()
    this.tools.close()
    this.conn?.close()
    if (this.proc) {
      this.proc.stdin?.end()
      const proc = this.proc
      const kill = (signal: NodeJS.Signals) => {
        if (proc.exitCode == null && !proc.signalCode) proc.kill(signal)
      }
      setTimeout(() => kill('SIGTERM'), 500).unref()
      setTimeout(() => kill('SIGKILL'), 2000).unref()
    }
    this.onClose()
  }
}
