import type { Storage } from '../infrastructure/storage/index.js'
import type { Call, Results } from '../shared/contracts.js'
import type { AgentService } from './agent-service.js'
import type { TurnManager } from './turn-manager.js'
import { check, codeOf } from '../shared/check.js'
import { resolve, isAbsolute } from 'node:path'
export type SessionMethod =
  | 'state'
  | 'rename'
  | 'cancelChild'
  | 'dismissNotice'
  | 'config'
  | 'forget'
  | 'close'
  | 'disconnect'
  | 'connect'
  | 'login'
  | 'terminalLogin'
  | 'loginIO'
  | 'logout'
  | 'options'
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
    check(cwd && isAbsolute(cwd), 'error.absoluteCwd')
    const dir = resolve(cwd)
    const live = this.agents.link(agent, dir, false)
    if (method === 'loginIO') {
      const login = live?.login
      check(
        login &&
          live &&
          login.id === p.loginId &&
          login.session === p.session &&
          agent,
        'error.loginClosed',
      )
      if (p.cancel) {
        login.close()
        live.login = undefined
        return { status: 'cancelled', output: '' }
      }
      const result = await live.idle.run(() => login.exchange(p.input, p.cols))
      check(live.login === login, 'error.loginCancelled')
      if (result.status !== 'running') {
        login.close()
        live.login = undefined
        if (result.status === 'success') {
          // Publish the replacement as one change. An intermediate offline
          // snapshot would unmount the PTY before its final RPC returns.
          live.close(false)
          try {
            const connected = await this.agents.link(agent, dir).ready
            connected.noticeKey = 'error.terminalComplete'
          } finally {
            this.db.changed()
          }
        }
      }
      return result
    }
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
          x.questions.items().map((q) => x.question(q)),
        ),
      }
    }
    check(agent, 'error.addAgent')
    db.agent(agent)
    const idle = () =>
      check(
        !db.list().some((c) => c.agent === agent && busy.has(c.id)),
        'error.stopRunning',
      )
    if (method === 'cancelChild' || method === 'dismissNotice') {
      check(
        row && live && live.active.get(row.sid) === row.id,
        'error.disconnected',
      )
      if (method === 'cancelChild')
        return live.cancelChild(row.sid, p.childId, p.cancelKey)
      const state = live.sessions.get(row.sid)!
      state.notices = state.notices.filter((n) => n.id !== p.noticeId)
      return
    }
    if (method === 'terminalLogin') {
      idle()
      check(
        live &&
          !live.questions.pending.size &&
          ![...live.active.keys()].some((sid) =>
            live.children
              .list(sid)
              .some(
                (c) => c.state === 'running' || c.state === 'requires_action',
              ),
          ),
        'error.connect',
      )
      return live.idle.run(() => live.startLogin(p))
    }
    check(!live?.login || method === 'disconnect', 'error.finishLogin')
    if (row && method !== 'rename')
      check(!busy.has(row.id), 'error.stopCurrent')
    if (method === 'config') {
      check(
        row && live && live.active.get(row.sid) === row.id,
        'error.reconnect',
      )
      busy.set(row.id, { configuring: true })
      try {
        await live.idle.run(() => live.configure(row.sid, p))
      } finally {
        busy.delete(row.id)
      }
      return
    }
    if (method === 'forget' || method === 'close') {
      check(row, 'error.noSelection')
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
        l.idle.touch()
        return l.info
      case 'login':
        check(
          l.info.authMethods?.some(
            (m) =>
              m.id === p.methodId &&
              (!('type' in m) || (m as { type?: string }).type === 'agent'),
          ),
          'error.authMethod',
        )
        return l.authenticate(p.methodId)
      case 'logout':
        idle()
        check(l.caps.auth?.logout, 'error.logout')
        await l.request('logout', {})
        l.close()
        return
      case 'options':
        return l.queryOptions(row?.sid ?? p.sid)
      case 'new':
        return l.open(undefined, 'auto', undefined, p.configOptions)
      case 'list':
        check(l.sc.list, 'error.list')
        return l.request('session/list', {
          cwd: dir,
          ...(p.cursor != null ? { cursor: p.cursor } : {}),
        })
      case 'open':
      case 'rename':
      case 'delete': {
        const sid = row?.sid || p.sid
        check(sid, 'error.sessionId')
        l.checkRoot(sid)
        const known =
          row ?? db.list(dir).find((c) => c.agent === agent && c.sid === sid)
        if (method === 'open')
          return l.open(known, p.mode, sid, p.configOptions)
        if (method === 'rename') {
          check(l.sc.title, 'error.rename')
          const { title } = await l.request('session/set_title', {
            sessionId: sid,
            title: p.title,
          })
          check(title?.trim(), 'error.title')
          if (known) db.setTitle(known.id, title, true)
          return title
        }
        check(l.sc.delete, 'error.delete')
        check(!known || !busy.has(known.id), 'error.stop')
        await l.end(sid)
        await l.request('session/delete', { sessionId: sid }).catch((e) => {
          if (codeOf(e) !== -32002) throw e
        })
        if (known) db.remove(known.id)
      }
    }
  }
}
