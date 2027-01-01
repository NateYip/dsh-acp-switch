import type { Logger } from '@acp-switch/log'
import { Link } from '../infrastructure/acp/link.js'
import type { LocalCapabilities } from '../infrastructure/acp/local-tools.js'
import type { TerminalProvider } from '../infrastructure/acp/terminal-login.js'
import type { HistoryFactory } from '../infrastructure/acp/session-history.js'
import type { Storage } from '../infrastructure/storage/index.js'
import type { TurnManager } from './turn-manager.js'
import type { Call } from '../shared/contracts.js'
import { check } from '../shared/check.js'
import { defaults } from '../shared/preferences.js'

export class AgentService {
  readonly links = new Map<string, Link>()
  nativeCapabilities?: () => LocalCapabilities
  private idleReleaseMinutes = defaults.idleReleaseMinutes
  constructor(
    private db: Storage,
    private terminals?: TerminalProvider,
    private history?: HistoryFactory,
    private logger?: Logger,
  ) {}
  setIdleReleaseMinutes(minutes: number) {
    if (minutes === this.idleReleaseMinutes) return
    this.idleReleaseMinutes = minutes
    for (const link of this.links.values()) link.idle.setMinutes(minutes)
  }
  link(agent: string, cwd: string, create?: true): Link
  link(
    agent: string | null | undefined,
    cwd: string | undefined,
    create: false,
  ): Link | undefined
  link(agent?: string | null, cwd?: string, create = true) {
    const key = JSON.stringify([agent, cwd])
    if (create && !this.links.has(key)) {
      check(cwd, 'error.missingCwd')
      const l = new Link(
        this.db,
        this.db.agent(agent),
        cwd,
        () => {
          if (this.links.get(key) === l) this.links.delete(key)
        },
        this.terminals,
        this.history,
        this.logger,
      )
      l.tools.nativeCapabilities = this.nativeCapabilities
      l.idle.setMinutes(this.idleReleaseMinutes)
      this.links.set(key, l)
    }
    return this.links.get(key)
  }
  async change(
    turns: TurnManager,
    ...[method, p]: Call<'secret' | 'editAgent' | 'removeAgent'>
  ) {
    const a = this.db.agent(p.agent)
    const related = this.db.list().filter((c) => c.agent === a.id)
    check(!related.some((c) => turns.busy.has(c.id)), 'error.stopRunning')
    if (method === 'removeAgent') check(!related.length, 'error.removeChats')
    let updated
    if (method === 'editAgent') {
      const same =
        p.command === a.command &&
        JSON.stringify(p.args) === JSON.stringify(a.args)
      updated = this.db.add(
        { ...p, registryId: same ? a.registryId : undefined },
        a.id,
      )
    }
    for (const l of this.links.values()) if (l.agent.id === a.id) l.close()
    if (method === 'editAgent') return updated
    if (method === 'secret') return this.db.setSecret(a, p.name, p.value)
    for (const name of [...a.secrets]) await this.db.setSecret(a, name, '')
    this.db.saveAgents(this.db.agents.filter((x) => x !== a))
  }
}
