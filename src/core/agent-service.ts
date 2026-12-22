import { Link } from '../infrastructure/acp/link.js'
import type { Storage } from '../infrastructure/storage/index.js'
import type { TurnManager } from './turn-manager.js'
import type { Call } from '../shared/contracts.js'
import { check } from '../shared/check.js'

export class AgentService {
  readonly links = new Map<string, Link>()
  constructor(private db: Storage) {}
  link(agent: string, cwd: string, create?: true): Link
  link(
    agent: string | null | undefined,
    cwd: string | undefined,
    create: false,
  ): Link | undefined
  link(agent?: string | null, cwd?: string, create = true) {
    const key = JSON.stringify([agent, cwd])
    if (create && !this.links.has(key)) {
      check(cwd, '缺少工作目录')
      const l = new Link(this.db, this.db.agent(agent), cwd, () => {
        if (this.links.get(key) === l) this.links.delete(key)
      })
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
    check(!related.some((c) => turns.busy.has(c.id)), '请先停止进行中的任务')
    if (method === 'removeAgent')
      check(!related.length, '请先移除此 Agent 的本地会话')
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
