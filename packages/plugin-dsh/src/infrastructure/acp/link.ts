import type * as acp from '@agentclientprotocol/sdk'
import type { Logger, ScopedLogger } from '@acp-switch/log'
import type { ChildProcess } from 'node:child_process'
import type { HistoryFactory, SessionHistory } from './session-history.js'
import type { Storage } from '../storage/index.js'
import type { Agent } from '../../shared/schemas.js'
import type {
  Event,
  LiveNotice,
  Question,
  ActiveConfig,
  Chat,
  Publish,
  Config,
} from '../../shared/events.js'
import type { Payload } from '../../shared/contracts.js'
import pkg from '../../../../../package.json' with { type: 'json' }

export interface TurnAccess {
  interact: InteractionHandler
  local(): LocalBackend
}
type LiveSession = ActiveConfig & {
  history?: SessionHistory
  access?: TurnAccess
  publish?: Publish
  onActivity?: () => void
  promptId?: acp.JsonRpcId
  collect?: string[]
  notices: LiveNotice[]
}
type Replay = Partial<ActiveConfig> & {
  capture: boolean
  events: Event[]
  notices: LiveNotice[]
}
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { delimiter, dirname, isAbsolute, basename, join } from 'node:path'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { executableName, searchPaths } from '../discovery.js'
import { windowsNpx } from './windows-npx.js'
import { Readable, Writable } from 'node:stream'
import {
  problem,
  check,
  codeOf,
  formatMessage,
  type MessageKey,
} from '../../shared/check.js'
import { choices } from '../../shared/model-options.js'
import {
  Interactions,
  type InteractionHandler,
} from '../../core/interaction.js'
import { LocalTools, type LocalBackend } from './local-tools.js'
import { Children } from './children.js'
import { IdleRelease } from './idle-release.js'
import {
  TerminalLogin,
  canLogin,
  type TerminalProvider,
} from './terminal-login.js'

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
  children = new Children()
  // A timed-out prompt can still produce notifications without a turn ID.
  private detached = new Set<string>()
  questions: Interactions = new Interactions(
    () => {
      this.idle.touch()
      this.db.changed()
    },
    (item, signal) => {
      const sid = item.params.sessionId
      if (!sid) return
      return this.sessions
        .get(this.children.root(sid))
        ?.access?.interact(this.question(item), signal)
    },
  )
  tools = new LocalTools(this)
  sessions = new Map<string, LiveSession>()
  replay = new Map<string, Replay>()
  creating = 0
  private early = new Map<string, Replay>()
  closed = false
  ready: Promise<this>
  proc?: ChildProcess
  conn!: acp.ClientConnection
  info!: acp.InitializeResponse
  caps: acp.AgentCapabilities = {}
  sc: acp.SessionCapabilities = {}
  auth?: acp.AuthStatusResponse
  private authRevision = 0
  terminalLoginKey?: string
  private terminalLogin?: TerminalLogin
  get login() {
    return this.terminalLogin
  }
  set login(login: TerminalLogin | undefined) {
    this.terminalLogin = login
    this.idle.touch()
  }
  readonly idle: IdleRelease = new IdleRelease(
    () =>
      !this.closed &&
      !!this.info &&
      !this.creating &&
      !this.replay.size &&
      !this.login &&
      !this.questions.pending.size &&
      !this.questions.hasUrls &&
      !this.tools.hasActive() &&
      !this.children.hasActive() &&
      // Never strand a live chat that open() cannot restore after restart.
      (!this.active.size || !!this.sc.resume || !!this.caps.loadSession),
    () => this.close(),
  )
  noticeKey?: MessageKey
  get notice() {
    return this.noticeKey && formatMessage(this.noticeKey)
  }
  private readonly log?: ScopedLogger
  constructor(
    private db: Storage,
    readonly agent: Agent,
    readonly cwd: string,
    private onClose: () => void,
    private terminals?: TerminalProvider,
    private openHistory?: HistoryFactory,
    logger?: Logger,
  ) {
    this.log = logger?.child('link')
    this.ready = this.idle
      .run(() => this.start())
      .catch((e) => {
        this.close()
        throw e
      })
  }
  private async launch() {
    const env = await this.db.environment(this.agent)
    const a = this.agent
    let command = a.command
    const name = executableName(basename(command)) || basename(command)
    const launcher = a.registryId && ['npx', 'uvx'].includes(name)
    if (process.platform === 'win32') {
      // Storage returns a plain object; Windows often spells PATH as Path.
      for (const key of Object.keys(env)) {
        if (key !== 'PATH' && key.toUpperCase() === 'PATH') {
          env.PATH ??= env[key]
          delete env[key]
        }
      }
    }
    // A GUI process may not inherit the shell's Node installation. Keep an
    // explicitly configured PATH, and don't resolve npx via the project's .bin.
    if (
      ![...Object.keys(a.env), ...a.secrets].some((key) =>
        process.platform === 'win32'
          ? key.toUpperCase() === 'PATH'
          : key === 'PATH',
      )
    ) {
      const dirs = await searchPaths(undefined, env.PATH)
      if (a.registryId && isAbsolute(a.command))
        dirs.unshift(dirname(a.command))
      env.PATH = [...new Set(dirs)].join(delimiter)
    }
    let cwd = this.cwd
    let args = a.args
    if (launcher) {
      const isolated = join(this.db.dir, 'launchers', a.id)
      await mkdir(isolated, { recursive: true, mode: 0o700 })
      if (name === 'uvx') {
        // Resolve project configuration separately from the tool's working directory.
        args = ['--project', isolated, ...args]
      } else {
        cwd = isolated
        if (process.platform === 'win32') {
          const npx = await windowsNpx(command, args, env, isolated, this.cwd)
          command = npx.command
          args = npx.args
        } else {
          // npm resolves the package and builds PATH outside the workspace.
          // Only its final npx command changes directory, never install scripts.
          const shell = join(isolated, 'agent-shell')
          const tmp = `${shell}.${randomUUID()}`
          await writeFile(
            tmp,
            `#!/bin/sh
if [ "$npm_lifecycle_event" = npx ]; then
  cd "\${DSH_ACP_CWD:?}" || exit 1
  export PWD INIT_CWD="$PWD"
  unset DSH_ACP_CWD npm_config_script_shell
fi
exec /bin/sh "$@"
`,
            { mode: 0o700, flag: 'wx' },
          )
          await rename(tmp, shell)
          env.DSH_ACP_CWD = this.cwd
          args = [`--script-shell=${shell}`, ...args]
        }
      }
    }
    env.PWD = cwd
    check(!this.closed, 'error.closed')
    return { cwd, env, launcher, command, args }
  }
  async startLogin({ key, session, methodId }: Payload<'terminalLogin'>) {
    const method = this.info.authMethods?.find((m) => m.id === methodId)
    check(
      this.terminals &&
        this.terminalLoginKey === key &&
        method &&
        'type' in method &&
        method.type === 'terminal',
      'error.loginChanged',
    )
    check(!this.login, 'error.loginBusy')
    const login = new TerminalLogin(
      session,
      () => {
        if (this.login === login) this.login = undefined
      },
      () => this.db.live.emit('frame', { type: 'login', session }),
    )
    this.login = login
    try {
      const { cwd, env, command, args } = await this.launch()
      await login.start(this.terminals, command, args, cwd, env, method)
      return login.id
    } catch {
      login.close()
      if (this.login === login) this.login = undefined
      throw problem('error.interactiveLogin')
    }
  }
  private async start(): Promise<this> {
    const { cwd, env, launcher, command, args } = await this.launch()
    const proc = (this.proc = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    }))
    proc.stdin.on('error', () => this.close())
    proc.once('error', () => this.close())
    proc.once('exit', () => this.close())
    const app = client({ name: 'dsh-acp-switch' })
      .onNotification('auth/status_update', ({ params }) => {
        this.setAuth(params)
      })
      .onNotification('session/update', ({ params }) =>
        this.update(params.sessionId, params.update),
      )
      .onNotification(
        'elicitation/complete',
        ({ params: { elicitationId: id } }) => {
          const entry = this.questions.finishUrl(id)
          if (!entry) return
          const sid = entry.sessionId
          this.idle.touch()
          this.db.changed()
          if (!sid) this.noticeKey = 'error.externalComplete'
          if (sid)
            this.update(sid, {
              sessionUpdate: 'notice',
              message: formatMessage('error.externalComplete'),
              messageKey: 'error.externalComplete',
            })
        },
      )
      .onRequest('session/request_permission', ({ params, signal }) => {
        if (!this.accepts(params.sessionId, true))
          return { outcome: { outcome: 'cancelled' as const } }
        this.touch(params.sessionId)
        return this.questions
          .ask('permission', params, signal)
          .finally(() => this.touch(params.sessionId))
      })
      .onRequest('elicitation/create', ({ params, signal }) => {
        let sid =
          'sessionId' in params && typeof params.sessionId === 'string'
            ? params.sessionId
            : undefined
        // Request-scoped forms may also belong to auth/configuration. Only
        // associate a form with a turn on an exact JSON-RPC request match.
        if (!sid && 'requestId' in params && params.requestId != null) {
          for (const [id, session] of this.sessions) {
            if (session.promptId !== params.requestId) continue
            sid = id
            break
          }
        }
        if (sid && !this.accepts(sid, true))
          return { action: 'cancel' as const }
        this.touch(sid)
        return this.questions
          .ask(
            'elicitation',
            sid ? { ...params, sessionId: sid } : params,
            signal,
          )
          .finally(() => this.touch(sid))
      })
    const local = this.tools.register(app)
    const caps: acp.ClientCapabilities = {
      ...local,
      elicitation: { form: {}, url: {} },
      session: { configOptions: { boolean: {} }, notices: {}, compaction: {} },
      plan: {},
      subagents: {},
    }
    if (this.terminals?.spawnTerminal && canLogin(this.agent.command)) {
      caps.auth = { terminal: true }
      this.terminalLoginKey = randomUUID()
    }
    const stream = ndJsonStream(
      Writable.toWeb(proc.stdin),
      Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>,
      { maxMessageBytes: 64 * 1024 ** 2 },
    )
    // The SDK assigns request IDs internally; observe them before serialization.
    const writer = stream.writable.getWriter()
    this.conn = app.connect({
      readable: stream.readable,
      writable: new WritableStream<acp.AnyMessage>({
        write: (message) => {
          if (
            'method' in message &&
            message.method === 'session/prompt' &&
            'id' in message
          ) {
            const { sessionId } = message.params as acp.PromptRequest
            const session = this.sessions.get(sessionId)
            if (session?.onActivity) session.promptId = message.id
          }
          return writer.write(message)
        },
        close: () => writer.close(),
        abort: (reason) => writer.abort(reason),
      }),
    })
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
          clientInfo: {
            name: 'dsh-acp-switch',
            title: 'DSH ACP Switch',
            version: pkg.version,
          },
        },
        launcher ? 120000 : 20000,
      )
    } catch (e) {
      this.log?.error(
        'handshake_failed',
        e instanceof Error ? e.message : String(e),
        {
          agent: this.agent.name,
          cwd: this.cwd,
          launcher: !!launcher,
          code: codeOf(e),
        },
      )
      throw problem(launcher ? 'error.launch' : 'error.handshake')
    }
    check(this.info.protocolVersion === PROTOCOL_VERSION, 'error.protocol')
    this.caps = this.info.agentCapabilities ?? {}
    this.sc = this.caps.sessionCapabilities ?? {}
    this.log?.info('initialized', `${this.agent.name} ready`, {
      agent: this.agent.name,
      cwd: this.cwd,
      protocolVersion: this.info.protocolVersion,
      agentInfo: this.info.agentInfo
        ? {
            name: this.info.agentInfo.name,
            version: this.info.agentInfo.version,
          }
        : undefined,
      promptCapabilities: this.caps.promptCapabilities ?? null,
      loadSession: !!this.caps.loadSession,
      sessionCapabilities: Object.keys(this.sc),
    })
    void this.refreshAuth()
    return this
  }
  private clearLoginNotice() {
    if (
      this.noticeKey === 'error.signedIn' ||
      this.noticeKey === 'error.loginUnconfirmed'
    )
      this.noticeKey = undefined
  }
  private setAuth(status: acp.AuthStatusResponse) {
    this.authRevision++
    this.auth = status
    this.clearLoginNotice()
    this.db.changed()
  }
  async refreshAuth() {
    if (!this.caps.auth?.status) return
    const revision = this.authRevision
    const next = await this.request('auth/status', {}, 8000).catch(() => null)
    if (next && this.authRevision === revision && !this.closed)
      this.setAuth(next)
  }
  async authenticate(methodId: string) {
    this.clearLoginNotice()
    // Ignore pre-login queries, but keep notifications sent during authenticate.
    const revision = ++this.authRevision
    try {
      await this.request('authenticate', { methodId })
    } catch (e) {
      const code = codeOf(e)
      this.log?.warn(
        'auth_failed',
        e instanceof Error ? e.message : String(e),
        { agent: this.agent.name, methodId, code },
      )
      if (code === -32000) throw problem('error.loginRejected')
      if (code === -32800) throw problem('error.loginTimeout')
      if (typeof code === 'number' && code < 0)
        throw problem('error.loginRequest', { name: String(code) })
      throw e
    }
    if (this.authRevision === revision) this.auth = undefined
    await this.refreshAuth()
    check(!this.closed, 'error.closed')
    const state = this.auth?.state
    check(state !== 'unauthenticated', 'error.stillSignedOut')
    // Status is optional: authenticate alone is authoritative without it.
    const confirmed =
      !this.caps.auth?.status ||
      state === 'authenticated' ||
      state === 'not_required'
    this.noticeKey = confirmed ? 'error.signedIn' : 'error.loginUnconfirmed'
  }
  request<K extends acp.AgentRequestMethod>(
    method: K,
    params: acp.AgentRequestParamsByMethod[K],
    ms: number | null = 300000,
    signal?: AbortSignal,
  ): Promise<acp.AgentRequestResponsesByMethod[K]> {
    const limit =
      ms != null && Number.isFinite(ms) && ms > 0
        ? AbortSignal.timeout(ms)
        : undefined
    const cancellationSignal =
      signal && limit ? AbortSignal.any([signal, limit]) : (signal ?? limit)
    return this.idle.run(() =>
      this.conn.agent.request(method, params, {
        ...(cancellationSignal ? { cancellationSignal } : {}),
        stopWaitingOnCancel: true,
      }),
    )
  }
  touch(sid?: string) {
    if (!sid) return
    const root = this.children.root(sid) ?? sid
    this.sessions.get(root)?.onActivity?.()
  }
  hasPendingQuestion(root: string) {
    return [...this.questions.pending.values()].some(({ item: q }) => {
      const sid = q.params.sessionId
      return !!sid && (this.children.root(sid) ?? sid) === root
    })
  }
  async configure(
    sessionId: string,
    { revision, modeId, configId, value }: Payload<'config'>,
  ) {
    const state = this.sessions.get(sessionId)
    check(state && !this.closed, 'error.reconnect')
    check(state.revision === revision, 'error.configChanged')
    if (modeId != null) {
      check(
        !state.configOptions?.length &&
          state.modes &&
          state.modes.availableModes.some((m) => m.id === modeId),
        'error.mode',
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
        'error.option',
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
      check(Array.isArray(result.configOptions), 'error.configuration')
      state.configOptions = result.configOptions
    }
    state.revision = randomUUID()
  }
  accepts(sid: string, allowNew = false) {
    const root = this.children.root(sid)
    if (this.closed || this.detached.has(root) || this.children.known(root))
      return false
    if (this.active.has(root) || this.replay.has(root) || this.early.has(root))
      return true
    // A permission request can arrive before session/new returns the ID.
    // Unidentified sessions never get file or terminal access.
    if (!allowNew || this.early.size >= this.creating) return false
    this.early.set(root, { capture: false, events: [], notices: [] })
    return true
  }
  question(q: Question) {
    const sid = q.params.sessionId
    const child = sid ? this.children.get(sid) : undefined
    const flags = this.questions.flagsOf(q.id)
    return {
      ...q,
      agent: this.agent.name,
      cwd: child ? this.children.cwd(child.id, this.cwd) : this.cwd,
      child: child ? child.title || child.id : undefined,
      ...(flags?.outsideRoot ? { outsideRoot: true } : {}),
      ...(flags?.sensitiveTarget ? { sensitiveTarget: true } : {}),
    }
  }
  async cancelChild(root: string, sid: string, key: string) {
    const child = this.children.get(sid)
    check(
      child &&
        this.active.has(root) &&
        child.root === root &&
        child.cancelKey === key &&
        !child.cancelling &&
        child.state !== 'idle',
      'error.childCancel',
    )
    child.cancelling = true
    this.questions.cancel(sid)
    this.update(sid, { sessionUpdate: 'cancelling' })
    try {
      await this.idle.run(() =>
        this.conn.agent.notify('session/cancel', { sessionId: sid }),
      )
    } catch (e) {
      child.cancelling = false
      throw e
    }
  }
  update(sid: string, event: Event) {
    if (this.closed) return
    const child = this.children.get(sid)
    const root = child?.root ?? sid
    if (this.detached.has(root) || this.children.known(root)) return
    const session = this.sessions.get(root)
    session?.onActivity?.()
    switch (event.sessionUpdate) {
      case 'available_commands_update':
      case 'current_mode_update':
      case 'config_option_update':
      case 'subagent_update':
      case 'session_info_update':
      case 'notice':
      case 'cancelling': {
        const chat = this.active.get(root)
        this.db.changed(chat ? this.db.linked(chat) : undefined)
      }
    }
    let replay = this.replay.get(root) ?? this.early.get(root)
    if (!session && !replay) {
      if (!this.creating || this.early.size >= this.creating) return
      replay = { capture: false, events: [], notices: [] }
      this.early.set(root, replay)
    }
    if (!replay?.capture && event.sessionUpdate !== 'subagent_update') {
      this.idle.observe(sid, event)
      this.idle.touch()
    }
    if (event.sessionUpdate === 'notice' && 'severity' in event) {
      if (replay?.capture) return
      const notices = (session ?? replay)!.notices
      notices.push({
        id: randomUUID(),
        childId: child?.id,
        severity: event.severity,
        title: event.title,
        description: event.description,
      })
      if (notices.length > 5) notices.shift()
      return
    }
    if (event.sessionUpdate === 'subagent_update') {
      const target = event.sessionId
      if (
        this.active.has(target) ||
        this.replay.has(target) ||
        this.early.has(target) ||
        this.detached.has(target)
      )
        return
      const node = this.children.patch(sid, event, !!replay?.capture)
      if (!node) return
      if (!replay?.capture) {
        if (event.state?.state === 'idle') {
          this.idle.clear(target)
          if (node.reason === 'cancelled') {
            this.questions.cancel(target)
            this.tools.close(target)
          }
        }
        this.idle.touch()
      }
    }
    // Store child transcripts in receive order alongside their root, but never
    // merge the child's model, commands, title, text or cost into its parent.
    event = { ...event, childId: child?.id }
    if (child) {
      if (event.sessionUpdate === 'available_commands_update') return
      if (event.sessionUpdate === 'current_mode_update' && !replay?.capture)
        child.mode = event.currentModeId
      if (event.sessionUpdate === 'config_option_update' && !replay?.capture) {
        child.booleanConfig = {}
        child.config = event.configOptions.map((o, i) => {
          if (o.type === 'boolean') {
            child.booleanConfig![i] = { name: o.name, value: o.currentValue }
            return o.name + ' · ' + o.currentValue
          }
          return (
            o.name +
            ' · ' +
            (choices(o).find((x) => x.value === o.currentValue)?.name ??
              o.currentValue)
          )
        })
      }
      if (replay) replay.events.push(event)
      else this.publish(root, event)
      return
    }
    if (event.sessionUpdate === 'available_commands_update') {
      const list = commandList(event.availableCommands)
      const state = replay ?? this.sessions.get(sid)
      if (state) {
        if (JSON.stringify(state.availableCommands) !== JSON.stringify(list)) {
          state.availableCommands = list
          state.commandRevision = randomUUID()
        }
      }
      return
    }
    if (replay) {
      if (event.sessionUpdate === 'config_option_update')
        replay.configOptions = event.configOptions
      replay.events.push(event)
      return
    }
    const s = this.sessions.get(sid)!
    if (event.sessionUpdate === 'config_option_update') {
      s.configOptions = event.configOptions
      s.revision = randomUUID()
    }
    if (event.sessionUpdate === 'current_mode_update' && s.modes) {
      s.modes.currentModeId = event.currentModeId
      s.revision = randomUUID()
    }
    this.publish(sid, event)
    if (
      event.sessionUpdate === 'agent_message_chunk' &&
      event.content.type === 'text' &&
      s.collect
    )
      s.collect.push(event.content.text)
  }
  private publish(root: string, event: Event) {
    const id = this.active.get(root)
    if (!id) return
    const seq = this.db.append(id, event)
    const publish = this.sessions.get(root)?.publish
    if (publish) publish(event, seq)
    else this.db.recordActivity(id, event, seq)
  }
  private workspace() {
    const { additionalDirectories } = this.agent
    if (additionalDirectories.length)
      check(this.sc.additionalDirectories, 'error.directories')
    return {
      cwd: this.cwd,
      ...(additionalDirectories.length ? { additionalDirectories } : {}),
    }
  }
  async queryOptions(sessionId?: string) {
    check(this.sc.options, 'error.sessionOptions')
    if (sessionId) {
      this.checkRoot(sessionId)
      check(this.caps.loadSession || this.sc.resume, 'error.restore')
    }
    // Deliberately exclude MCP, the history relay and system instructions.
    return this.request('session/options', {
      ...this.workspace(),
      ...(sessionId ? { sessionId } : {}),
    })
  }
  options(configOptions?: Payload<'new'>['configOptions']) {
    const { mcpServers, systemPrompt } = this.agent
    if (configOptions?.length) check(this.sc.options, 'error.sessionOptions')
    for (const m of mcpServers)
      if ('type' in m)
        check(this.caps.mcpCapabilities?.[m.type], 'error.mcp', {
          name: String(m.type),
        })
      else check(isAbsolute(m.command), 'error.mcpPath', { name: m.name })
    if (systemPrompt) {
      check(this.sc.systemPrompt, 'error.systemPrompt')
      if (systemPrompt.mode === 'override')
        check(
          this.sc.systemPrompt?.mode?.override,
          'error.systemPromptOverride',
        )
    }
    return {
      ...this.workspace(),
      mcpServers,
      ...(configOptions?.length ? { configOptions } : {}),
      ...(systemPrompt
        ? {
            systemPrompt: {
              mode: systemPrompt.mode,
              content: [{ type: 'text' as const, text: systemPrompt.text }],
            },
          }
        : {}),
    }
  }
  open(
    row?: Chat | null,
    mode: 'auto' | 'resume' | 'load' = 'auto',
    external?: string,
    configOptions?: Payload<'new'>['configOptions'],
  ) {
    return this.idle.run(() =>
      this.openSession(row, mode, external, configOptions),
    )
  }
  private async openSession(
    row: Chat | null | undefined,
    mode: 'auto' | 'resume' | 'load',
    external?: string,
    configOptions?: Payload<'new'>['configOptions'],
  ) {
    check(!this.login, 'error.finishLogin')
    const sid = row?.sid ?? external
    if (sid) this.checkRoot(sid)
    const existing = (id: string) => {
      check(!configOptions?.length, 'error.sessionAlreadyActive')
      return this.db.get(id)
    }
    const active = sid && this.active.get(sid)
    if (active) return existing(active)
    const options = this.options(configOptions)
    let history = options.mcpServers.some(
      (server) => server.name === 'acp-history',
    )
      ? undefined
      : await this.openHistory?.().catch(() => undefined)
    try {
      check(!this.closed, 'error.closed')
      const openedMeanwhile = sid && this.active.get(sid)
      if (openedMeanwhile) return existing(openedMeanwhile)
      if (history) {
        check(isAbsolute(history.server.command), 'error.mcpPath', {
          name: history.server.name,
        })
        options.mcpServers = [...options.mcpServers, history.server]
      }
      const opened = await this.startSession(row, mode, sid, options, history)
      history = undefined // the live session now owns the bridge
      return opened
    } catch (e) {
      if (codeOf(e) !== -32000) throw e
      this.clearLoginNotice()
      throw problem(
        sid ? 'error.restoreLoginRequired' : 'error.newLoginRequired',
      )
    } finally {
      await history?.close().catch(() => {})
    }
  }
  private async startSession(
    row: Chat | null | undefined,
    mode: 'auto' | 'resume' | 'load',
    sid: string | undefined,
    options: ReturnType<Link['options']>,
    history?: SessionHistory,
  ) {
    let result: Pick<Config, 'configOptions' | 'modes'>
    let availableCommands: acp.AvailableCommand[] | undefined
    let notices: LiveNotice[] = []
    if (sid) {
      check(!this.replay.has(sid), 'error.restoring')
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
        'error.restore',
      )
      const replay: Replay = {
        capture: mode === 'load',
        events: [],
        notices: [],
      }
      this.replay.set(sid, replay)
      try {
        result = await this.request(
          mode === 'load' ? 'session/load' : 'session/resume',
          {
            sessionId: sid,
            ...options,
          },
        )
        if (!options.configOptions)
          result.configOptions ??= replay.configOptions
        availableCommands = replay.availableCommands
        notices = replay.notices
        row ??= this.db.create(this.agent.id, this.cwd, sid)
        this.db.restore(row.id, replay.events, replay.capture)
      } catch (e) {
        this.release(sid)
        throw e
      } finally {
        this.replay.delete(sid)
      }
    } else {
      this.creating++
      try {
        const created = await this.request('session/new', options)
        check(created.sessionId, 'error.noSessionId')
        this.checkRoot(created.sessionId)
        result = created
        row = this.db.create(this.agent.id, this.cwd, created.sessionId)
        const early = this.early.get(created.sessionId)
        if (early) {
          availableCommands = early.availableCommands
          notices = early.notices
          if (!options.configOptions)
            result.configOptions ??= early.configOptions
          this.db.restore(row.id, early.events, false)
          this.early.delete(created.sessionId)
        }
      } finally {
        this.creating--
        if (!this.creating) {
          for (const id of this.early.keys()) this.release(id)
          this.early.clear()
        }
      }
    }
    check(!this.closed, 'error.closed')
    check(!this.active.has(row.sid), 'error.inUse')
    history?.bind({
      instance: this.agent.id,
      sessionId: row.sid,
      generation: row.id,
    })
    this.active.set(row.sid, row.id)
    this.sessions.set(row.sid, {
      history,
      notices,
      revision: randomUUID(),
      availableCommands: availableCommands ?? [],
      commandRevision: randomUUID(),
      configOptions: result.configOptions,
      modes: result.modes,
    })
    this.db.touch(row.id)
    this.db.changed(this.db.linked(row.id))
    return this.db.get(row.id)
  }
  checkRoot(sid: string) {
    check(!this.children.known(sid), 'error.childSession')
    check(!this.detached.has(sid), 'error.stopTimeout')
  }
  isolate(sid: string) {
    if (this.closed || !this.active.has(sid)) return
    this.detached.add(sid)
    this.release(sid)
    if (this.sc.close)
      void this.request('session/close', { sessionId: sid }, 5000).then(
        () => this.detached.delete(sid),
        (e) => {
          if (codeOf(e) === -32002) this.detached.delete(sid)
        },
      )
  }
  async end(sid: string) {
    if (!this.active.has(sid)) return
    if (this.sc.close)
      await this.request('session/close', { sessionId: sid }).catch((e) => {
        if (codeOf(e) !== -32002) throw e
      })
    this.release(sid)
  }
  private release(sid: string) {
    for (const c of this.children.list(sid)) {
      this.idle.clear(c.id)
      this.questions.cancel(c.id)
      this.tools.close(c.id)
    }
    this.idle.clear(sid)
    this.children.clear(sid)
    this.questions.cancel(sid)
    this.tools.close(sid)
    this.active.delete(sid)
    void this.sessions
      .get(sid)
      ?.history?.close()
      .catch(() => {})
    this.sessions.delete(sid)
    this.idle.touch()
    this.db.changed()
  }
  close(notify = true) {
    if (this.closed) return
    this.closed = true
    this.log?.info('closed', `${this.agent.name} disconnected`, {
      agent: this.agent.name,
      cwd: this.cwd,
      exitCode: this.proc?.exitCode ?? null,
      signalCode: this.proc?.signalCode ?? null,
      hadInfo: !!this.info,
    })
    for (const state of this.sessions.values())
      void state.history?.close().catch(() => {})
    this.idle.setMinutes(0)
    this.login?.close()
    this.login = undefined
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
    if (notify) this.db.changed()
  }
}
