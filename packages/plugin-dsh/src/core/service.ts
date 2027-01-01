import { join } from 'node:path'
import { createLogger, type Logger } from '@acp-switch/log'
import { Storage } from '../infrastructure/storage/index.js'
import { discover, addPreset } from '../infrastructure/discovery.js'
import { AgentService } from './agent-service.js'
import { SessionService, type SessionMethod } from './session-service.js'
import { TurnManager } from './turn-manager.js'
import {
  parseCall,
  type Call,
  type Method,
  type Params,
  type Results,
} from '../shared/contracts.js'
import type { GatewayMode } from '../shared/events.js'
import type { LocalCapabilities } from '../infrastructure/acp/local-tools.js'
import type { TerminalProvider } from '../infrastructure/acp/terminal-login.js'
import type { HistoryFactory } from '../infrastructure/acp/session-history.js'
import {
  problem,
  check,
  formatMessage,
  type MessageKey,
} from '../shared/check.js'

export type ServiceMethod =
  | SessionMethod
  | 'add'
  | 'addPreset'
  | 'discover'
  | 'answer'
  | 'draft'
  | 'send'
  | 'cancel'
  | 'secret'
  | 'removeAgent'
  | 'editAgent'
export class Service {
  readonly db: Storage
  readonly logger: Logger
  private readonly agents: AgentService
  private readonly turns: TurnManager
  private readonly sessions: SessionService
  readonly prompt: TurnManager['prompt']
  readonly cancel: TurnManager['cancel']
  readonly link: AgentService['link']
  gatewayStatus:
    { key: MessageKey; name?: string } | { key?: undefined; text: string } = {
    key: 'error.gatewayOff',
  }
  get gateway() {
    const status = this.gatewayStatus
    return status.key ? formatMessage(status.key, status) : status.text
  }
  gatewayMode: GatewayMode = 'off'
  constructor(
    dir: string,
    terminals?: TerminalProvider,
    history?: HistoryFactory,
    logger: Logger = createLogger({ file: join(dir, 'diagnostics.log') }),
  ) {
    this.db = new Storage(dir)
    this.logger = logger
    this.agents = new AgentService(this.db, terminals, history, logger)
    this.link = this.agents.link.bind(this.agents)
    this.turns = new TurnManager(this.db, this.link, logger)
    this.sessions = new SessionService(this.db, this.agents, this.turns)
    this.prompt = this.turns.prompt.bind(this.turns)
    this.cancel = this.turns.cancel.bind(this.turns)
  }
  get busy() {
    return this.turns.busy
  }
  get links() {
    return this.agents.links
  }
  requireNativeTurn(capabilities: () => LocalCapabilities) {
    this.agents.nativeCapabilities = capabilities
    for (const link of this.links.values())
      link.tools.nativeCapabilities = capabilities
  }
  setIdleReleaseMinutes(minutes: number) {
    this.agents.setIdleReleaseMinutes(minutes)
  }
  revokeHistory() {
    for (const link of this.links.values())
      for (const state of link.sessions.values()) state.history?.end()
  }
  async call<K extends ServiceMethod>(
    method: K,
    p: Params<K>,
  ): Promise<Results[K]>
  async call(method: Method, data: unknown): Promise<Results[ServiceMethod]> {
    const call = parseCall(method, data)
    return this.execute(call)
  }
  async execute(call: Call): Promise<Results[ServiceMethod]> {
    check(!this.turns.closed, 'error.serviceClosed')
    const [method, p] = call
    const db = this.db
    switch (method) {
      case 'discover':
        return discover(db.agents)
      case 'addPreset':
        return addPreset(db, p)
      case 'add':
        return db.add({ ...p, registryId: undefined })
      case 'answer':
        for (const l of this.links.values())
          if (l.questions.pending.has(p.request))
            return l.questions.answer(p.request, p)
        throw problem('error.expired')
      case 'draft':
        return db.draft(db.get(p.id).id, p.data)
      case 'send':
        return this.prompt(p.id, p.input)
      case 'cancel':
        return this.cancel(db.get(p.id))
    }
    switch (call[0]) {
      case 'secret':
      case 'removeAgent':
      case 'editAgent':
        return this.agents.change(this.turns, ...call)
      case 'state':
      case 'cancelChild':
      case 'dismissNotice':
      case 'rename':
      case 'config':
      case 'forget':
      case 'close':
      case 'disconnect':
      case 'connect':
      case 'login':
      case 'terminalLogin':
      case 'loginIO':
      case 'logout':
      case 'options':
      case 'new':
      case 'list':
      case 'open':
      case 'delete':
        return this.sessions.execute(this.gateway, ...call)
      default:
        throw problem('error.unknownOperation')
    }
  }
  async dispose() {
    if (this.turns.closed) return
    this.turns.closed = true
    for (const l of this.links.values()) l.close()
    this.db.close()
  }
}
