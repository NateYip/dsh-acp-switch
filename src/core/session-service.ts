import type { Storage } from '../infrastructure/storage/index.js'
import type { Call, Results } from '../shared/contracts.js'
import type { AgentService } from './agent-service.js'
import type { TurnManager } from './turn-manager.js'
import { check } from '../shared/check.js'
import { resolve, isAbsolute } from 'node:path'
export type SessionMethod =
  | 'state'
  | 'config'
  | 'forget'
  | 'close'
  | 'disconnect'
  | 'connect'
  | 'login'
  | 'logout'
  | 'new'
  | 'list'
  | 'open'
  | 'delete'
export class SessionService {
  constructor(
    private db: Storage,
    private agents: AgentService,
    private turns: TurnManager,
  ) {}
  async execute(
    gateway: string,
    ...[method, p]: Call<SessionMethod>
  ): Promise<Results[SessionMethod]> {
    const db = this.db,
      busy = this.turns.busy
    const row = p.id ? db.get(p.id) : null
    const agent = row?.agent ?? p.agent
    const cwd = row?.cwd ?? p.cwd
    check(cwd && isAbsolute(cwd), '请填写绝对工作目录')
    const dir = resolve(cwd)
    const live = this.agents.link(agent, dir, false)
    if (method === 'state') {
      const state = row && live?.sessions.get(row.sid)
      return {
        agents: db.agents,
        chats: db.list(dir),
        busy: [...busy.keys()],
        active: live ? [...live.active.values()] : [],
        info: live?.info,
        session: state
          ? {
              revision: state.revision,
              commandRevision: state.commandRevision,
              availableCommands: state.availableCommands,
              configOptions: state.configOptions,
              modes: state.modes,
            }
          : null,
        events: row ? db.events(row.id, p.after) : [],
        notice: live?.notice,
        gateway,
        questions: [...this.agents.links.values()].flatMap((x) =>
          x.questions
            .items()
            .map((q) => ({ ...q, agent: x.agent.name, cwd: x.cwd })),
        ),
      }
    }
    check(agent, '请先添加 Agent')
    db.agent(agent)
    const idle = () =>
      check(
        !db.list().some((c) => c.agent === agent && busy.has(c.id)),
        '请先停止进行中的任务',
      )
    if (row) check(!busy.has(row.id), '请先停止当前任务')
    if (method === 'config') {
      check(
        row && live && live.active.get(row.sid) === row.id,
        '请重新连接此 Agent',
      )
      busy.set(row.id, { configuring: true })
      try {
        await live.configure(row.sid, p)
      } finally {
        busy.delete(row.id)
      }
      return
    }
    if (method === 'forget' || method === 'close') {
      check(row, '未选择会话')
      await live?.end(row.sid)
      if (method === 'forget') db.remove(row.id)
      return
    }
    if (method === 'disconnect') {
      idle()
      live?.close()
      return
    }
    const l = await this.agents.link(agent, dir).ready
    switch (method) {
      case 'connect':
        return l.info
      case 'login':
        check(
          l.info.authMethods?.some(
            (m) => m.id === p.methodId && !('type' in m),
          ),
          '没有此认证方法',
        )
        await l.request('authenticate', { methodId: p.methodId })
        l.auth = undefined
        await l.refreshAuth()
        l.notice = '已完成登录'
        return
      case 'logout':
        idle()
        check(l.caps.auth?.logout, '不支持登出')
        await l.request('logout', {})
        l.close()
        return
      case 'new':
        return l.open()
      case 'list':
        check(l.sc.list, '不支持列出会话')
        return l.request('session/list', {
          cwd: dir,
          ...(p.cursor != null ? { cursor: p.cursor } : {}),
        })
      case 'open':
      case 'delete': {
        const sid = row?.sid || p.sid
        check(sid, '缺少会话 ID')
        const known =
          row ?? db.list(dir).find((c) => c.agent === agent && c.sid === sid)
        if (method === 'open') return l.open(known, p.mode, sid)
        check(l.sc.delete, '不支持删除会话')
        check(!known || !busy.has(known.id), '请先停止任务')
        await l.end(sid)
        await l.request('session/delete', { sessionId: sid })
        if (known) db.remove(known.id)
      }
    }
  }
}
