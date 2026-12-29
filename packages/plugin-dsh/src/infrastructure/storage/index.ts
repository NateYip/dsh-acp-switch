import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { AgentStore } from './agents.js'
import { check } from '../../shared/check.js'
import { z } from 'zod'
import { draft } from '../../shared/schemas.js'
import type {
  Chat,
  Binding,
  Event,
  StoredEvent,
  LiveFrame,
  HandoffMark,
} from '../../shared/events.js'

// The same plan, compaction or delegated conversation can continue after a
// DSH turn ends. Keep patching the first native card for that ACP entity.
function timelineKey(e: Event) {
  if (e.sessionUpdate === 'subagent_update') return 'child/' + e.sessionId
  if (e.childId) return 'child/' + e.childId
  switch (e.sessionUpdate) {
    case 'plan_update':
      return 'plan/' + e.plan.planId
    case 'plan_removed':
      return 'plan/' + e.planId
    case 'compaction_update':
    case 'compaction_summary_chunk':
      return 'compaction/' + e.compactionId
    case 'session_message':
    case 'session_message_chunk':
      return 'message/' + e.messageId
  }
}

const chatRow = z.object({
  id: z.string(),
  agent: z.string(),
  cwd: z.string(),
  sid: z.string(),
  title: z.string().nullable(),
  updated: z.number(),
  meta: z.string(),
}) satisfies z.ZodType<Chat>
const activeRow = chatRow.extend({ session: z.string() })
const bindingRow = activeRow.extend({
  previous: z.string().nullable(),
}) satisfies z.ZodType<Binding>
const pack = (data: Event) =>
  zstdCompressSync(Buffer.from(JSON.stringify(data)))
const unpack = (data: Uint8Array) =>
  JSON.parse(zstdDecompressSync(data).toString()) as Event
type PageRow = { seq: number; data: Uint8Array }
export type TitleSource = 'update' | 'rename'
export type TitleListener = (
  chatId: string,
  title: string,
  source: TitleSource,
) => void
export class Storage extends AgentStore {
  readonly live = new EventEmitter<{ frame: [LiveFrame] }>()
  changed(session?: string) {
    this.live.emit('frame', { type: 'menu', session })
  }
  private readonly db: DatabaseSync
  private statements = new Map<string, StatementSync>()
  private inTransaction = false
  private titleListeners = new Set<TitleListener>()
  private prepare(sql: string) {
    let stmt = this.statements.get(sql)
    if (!stmt) {
      stmt = this.db.prepare(sql)
      this.statements.set(sql, stmt)
    }
    return stmt
  }
  onTitle(listener: TitleListener) {
    this.titleListeners.add(listener)
    return () => {
      this.titleListeners.delete(listener)
    }
  }
  private emitTitle(id: string, title: string, source: TitleSource) {
    for (const listener of [...this.titleListeners]) {
      listener(id, title, source)
    }
  }
  constructor(dir: string) {
    super(dir)
    this.db = new DatabaseSync(join(dir, 'history.sqlite'))
    this.db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,agent TEXT,cwd TEXT,sid TEXT,title TEXT,updated INTEGER,meta TEXT DEFAULT '{}',UNIQUE(agent,cwd,sid));
 CREATE INDEX IF NOT EXISTS recent_chats ON chats(agent,cwd,updated);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,chat TEXT,data BLOB);
 CREATE INDEX IF NOT EXISTS history ON events(chat,seq);
 CREATE TABLE IF NOT EXISTS replay(chat TEXT, ordinal INTEGER, cutoff INTEGER, data BLOB, PRIMARY KEY(chat,ordinal));
 CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,data TEXT);
 PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS bindings(session TEXT,agent TEXT,cwd TEXT,chat TEXT REFERENCES chats(id) ON DELETE CASCADE,PRIMARY KEY(session,agent,cwd));
 CREATE TABLE IF NOT EXISTS selected(session TEXT PRIMARY KEY,chat TEXT UNIQUE REFERENCES chats(id) ON DELETE CASCADE,previous TEXT);
 CREATE TABLE IF NOT EXISTS turn_events(session TEXT,turn INTEGER,seq INTEGER PRIMARY KEY REFERENCES events(seq) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS turn_data ON turn_events(session,turn);
 CREATE TABLE IF NOT EXISTS timeline(chat TEXT,entity TEXT,seq INTEGER REFERENCES turn_events(seq) ON DELETE CASCADE,PRIMARY KEY(chat,entity));
 CREATE TABLE IF NOT EXISTS handoff(session TEXT,chat TEXT REFERENCES chats(id) ON DELETE CASCADE,data TEXT,PRIMARY KEY(session,chat));
 CREATE TABLE IF NOT EXISTS handoff_activity(
   session TEXT NOT NULL, input TEXT NOT NULL, speaker TEXT NOT NULL,
   seq INTEGER PRIMARY KEY REFERENCES turn_events(seq) ON DELETE CASCADE
 );
 CREATE INDEX IF NOT EXISTS handoff_input ON handoff_activity(session,input);
 `)
  }
  close() {
    this.live.removeAllListeners()
    this.titleListeners.clear()
    this.statements.clear()
    this.db.close()
  }
  private transaction(work: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    this.inTransaction = true
    try {
      work()
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    } finally {
      this.inTransaction = false
    }
  }
  list(cwd?: string) {
    return this.prepare(
      'SELECT * FROM chats WHERE (? IS NULL OR cwd=?) ORDER BY updated DESC,rowid DESC',
    )
      .all(cwd ?? null, cwd ?? null)
      .map((row) => chatRow.parse(row))
  }
  recentChats(agent: string, cwd: string, limit: number) {
    return this.prepare(
      'SELECT * FROM chats WHERE agent=? AND cwd=? ORDER BY updated DESC,rowid DESC LIMIT ?',
    )
      .all(agent, cwd, limit)
      .map((row) => chatRow.parse(row))
  }
  get(id: string) {
    const row = this.prepare('SELECT * FROM chats WHERE id=?').get(id)
    check(row, 'error.missingSession')
    return chatRow.parse(row)
  }
  create(agent: string, cwd: string, sid: string, title?: string) {
    const id = randomUUID()
    this.prepare(
      'INSERT INTO chats(id,agent,cwd,sid,title,updated) VALUES(?,?,?,?,?,?)',
    ).run(id, agent, cwd, sid, title || null, Date.now())
    return this.get(id)
  }
  touch(id: string) {
    this.prepare(
      'UPDATE chats SET updated=MAX(?,(SELECT MAX(updated)+1 FROM chats)) WHERE id=?',
    ).run(Date.now(), id)
  }
  append(id: string, event: Event) {
    let syncedTitle: string | undefined
    if (!event.childId && event.sessionUpdate === 'session_info_update') {
      const row = this.get(id)
      this.prepare('UPDATE chats SET title=?,meta=? WHERE id=?').run(
        event.title === undefined ? row.title : event.title,
        JSON.stringify({ ...JSON.parse(row.meta), ...event }),
        id,
      )
      if (typeof event.title === 'string' && event.title.trim()) {
        syncedTitle = event.title
      }
    }
    const seq = Number(
      this.prepare('INSERT INTO events(chat,data) VALUES(?,?)').run(
        id,
        pack(event),
      ).lastInsertRowid,
    )
    if (syncedTitle !== undefined && !this.inTransaction) {
      this.emitTitle(id, syncedTitle, 'update')
    }
    return seq
  }
  details(session: string, turn: number, after = 0): StoredEvent[] {
    return this.prepare(
      'SELECT seq,data FROM turn_events JOIN events USING(seq) WHERE session=? AND turn=? AND seq>? ORDER BY seq LIMIT 100',
    )
      .all(session, turn, after)
      .map((row) => {
        const { seq, data } = row as PageRow
        return { ...unpack(data), seq }
      })
  }
  events(id: string, after = 0): StoredEvent[] {
    return this.prepare(
      'SELECT seq,data FROM events WHERE chat=? AND seq>? ORDER BY seq LIMIT 500',
    )
      .all(id, after)
      .map((row) => {
        const { seq, data } = row as PageRow
        return { seq, ...unpack(data) }
      })
  }
  // Preserve native event IDs across remote loads. Bulk imports commit once.
  restore(id: string, events: Event[], capture: boolean) {
    if (!capture && !events.length) return
    let restoredTitle: string | null | undefined
    this.transaction(() => {
      const existing = this.hasEvents(id)
      for (const event of events) {
        const rootInfo =
          !event.childId && event.sessionUpdate === 'session_info_update'
        if (!existing || !capture || rootInfo) {
          this.append(id, event)
          if (rootInfo && event.title !== undefined) {
            restoredTitle = event.title
          }
        }
      }
      if (existing && capture) this.replaceReplay(id, events)
    })
    if (typeof restoredTitle === 'string' && restoredTitle.trim()) {
      this.emitTitle(id, restoredTitle, 'update')
    }
  }
  // session/load is a complete snapshot. Keep local event sequence numbers
  // intact: the native turn footer addresses them even after a fresh load.
  private replaceReplay(id: string, events: Event[]) {
    const cutoff = Number(
      this.prepare(
        'SELECT COALESCE(MAX(seq),0) AS last FROM events WHERE chat=?',
      ).get(id)?.last,
    )
    const store = this.prepare('INSERT INTO replay VALUES(?,?,?,?)')
    this.prepare('DELETE FROM replay WHERE chat=?').run(id)
    // Ordinals start at 1. An empty snapshot still needs a durable cutoff.
    if (!events.length) store.run(id, 0, cutoff, null)
    events.forEach((event, i) => store.run(id, i + 1, cutoff, pack(event)))
  }
  private replayTail(id: string) {
    return this.prepare(
      'SELECT ordinal,cutoff FROM replay WHERE chat=? ORDER BY ordinal DESC LIMIT 1',
    ).get(id) as { ordinal: number; cutoff: number } | undefined
  }
  history(id: string, after = 0): StoredEvent[] {
    const snapshot = this.replayTail(id)
    if (!snapshot) return this.events(id, after)
    const page = this.prepare(
      'SELECT ordinal,data FROM replay WHERE chat=? AND ordinal>? ORDER BY ordinal LIMIT 500',
    )
      .all(id, Math.max(0, after))
      .map((row) => {
        const { ordinal, data } = row as { ordinal: number; data: Uint8Array }
        return { ...unpack(data), seq: ordinal }
      })
    if (page.length === 500) return page
    const seq = snapshot.cutoff + Math.max(0, after - snapshot.ordinal)
    return page.concat(
      this.events(id, seq)
        .slice(0, 500 - page.length)
        .map((e) => ({
          ...e,
          seq: e.seq - snapshot.cutoff + snapshot.ordinal,
        })),
    )
  }

  draft(id: string, data?: unknown): ReturnType<typeof draft.parse> | null {
    if (data !== undefined) {
      const clean = draft.parse(data)
      this.prepare('INSERT OR REPLACE INTO drafts VALUES(?,?)').run(
        id,
        JSON.stringify(clean),
      )
    }
    return JSON.parse(
      (
        this.prepare('SELECT data FROM drafts WHERE id=?').get(id) as
          { data: string } | undefined
      )?.data || 'null',
    )
  }

  remove(id: string) {
    this.transaction(() => {
      for (const [table, col] of [
        ['handoff', 'chat'],
        ['replay', 'chat'],
        ['events', 'chat'],
        ['drafts', 'id'],
        ['chats', 'id'],
      ])
        this.prepare('DELETE FROM ' + table + ' WHERE ' + col + '=?').run(id)
    })
  }
  private hasEvents(id: string) {
    return !!this.prepare('SELECT 1 FROM events WHERE chat=? LIMIT 1').get(id)
  }
  setTitle(id: string, title: string, notify = false) {
    this.prepare('UPDATE chats SET title=? WHERE id=?').run(title, id)
    if (notify && title.trim()) this.emitTitle(id, title, 'rename')
  }
  current(session: string) {
    const row = this.prepare(
      'SELECT c.*,s.previous,s.session FROM selected s JOIN chats c ON c.id=s.chat WHERE s.session=?',
    ).get(session)
    return row ? bindingRow.parse(row) : undefined
  }
  active(cwd?: string) {
    return this.prepare(
      'SELECT c.*,s.session FROM selected s JOIN chats c ON c.id=s.chat WHERE (? IS NULL OR c.cwd=?) ORDER BY c.updated DESC',
    )
      .all(cwd ?? null, cwd ?? null)
      .map((row) => activeRow.parse(row))
  }
  unbind(session: string) {
    this.prepare('DELETE FROM selected WHERE session=?').run(session)
  }
  cached(session: string, agent: string, cwd: string) {
    return this.prepare(
      'SELECT chat FROM bindings WHERE session=? AND agent=? AND cwd=?',
    ).get(session, agent, cwd)?.chat as string | undefined
  }
  handoff(session: string, chat: string): HandoffMark | null {
    const row = this.prepare(
      'SELECT data FROM handoff WHERE session=? AND chat=?',
    ).get(session, chat) as { data: string } | undefined
    if (!row?.data) return null
    try {
      const parsed = JSON.parse(row.data) as HandoffMark
      if (!parsed || !Array.isArray(parsed.tail)) return null
      return parsed
    } catch {
      return null
    }
  }
  setHandoff(session: string, chat: string, mark: HandoffMark) {
    this.prepare(
      'INSERT OR REPLACE INTO handoff(session,chat,data) VALUES(?,?,?)',
    ).run(session, chat, JSON.stringify(mark))
  }
  // Link to native event IDs, not the virtual sequence numbers of a session/load.
  linkHandoffActivity(
    session: string,
    input: string,
    speaker: string,
    seqs: readonly number[],
  ) {
    if (!seqs.length) return
    this.transaction(() => {
      const link = this.prepare(
        `INSERT OR IGNORE INTO handoff_activity(session,input,speaker,seq)
         SELECT session,?,?,seq FROM turn_events WHERE session=? AND seq=?`,
      )
      for (const seq of seqs) link.run(input, speaker, session, seq)
    })
  }
  handoffVersion(session: string, cwd: string) {
    const row = this.prepare(
      `SELECT count(*) AS n, max(a.seq) AS latest FROM handoff_activity a
       JOIN events e ON e.seq=a.seq JOIN chats c ON c.id=e.chat
       WHERE a.session=? AND c.cwd=?`,
    ).get(session, cwd)!
    return `${row.n}:${row.latest}`
  }
  *handoffActivity(session: string, input: string, cwd: string) {
    const rows = this.prepare(
      `SELECT a.speaker,e.chat,e.data FROM handoff_activity a
       JOIN events e ON e.seq=a.seq JOIN chats c ON c.id=e.chat
       WHERE a.session=? AND a.input=? AND c.cwd=? ORDER BY a.seq`,
    ).iterate(session, input, cwd)
    for (const row of rows) {
      yield {
        chat: String(row.chat),
        speaker: String(row.speaker),
        event: unpack(row.data as Uint8Array),
      }
    }
  }
  occupied(id: string, session: string) {
    return !!this.prepare(
      'SELECT 1 FROM selected WHERE chat=? AND session<>?',
    ).get(id, session)
  }
  bind(session: string, row: Chat, previous: unknown) {
    this.transaction(() => {
      this.prepare(
        'INSERT INTO selected VALUES(?,?,?) ON CONFLICT(session) DO UPDATE SET chat=excluded.chat,previous=excluded.previous',
      ).run(session, row.id, JSON.stringify(previous ?? null))
      this.prepare('INSERT OR REPLACE INTO bindings VALUES(?,?,?,?)').run(
        session,
        row.agent,
        row.cwd,
        row.id,
      )
      this.touch(row.id)
    })
  }
  turnVersions(session: string): Record<number, number> {
    return Object.fromEntries(
      this.prepare(
        'SELECT turn,MAX(seq) AS latest FROM turn_events WHERE session=? GROUP BY turn',
      )
        .all(session)
        .map((x) => [Number(x.turn), Number(x.latest)]),
    )
  }
  linked(id?: string, agent?: string | null, cwd?: string, sid?: string) {
    return this.prepare(
      'SELECT s.session FROM selected s JOIN chats c ON c.id=s.chat WHERE c.id=? OR (c.agent=? AND c.cwd=? AND c.sid=?)',
    ).get(id ?? null, agent ?? null, cwd ?? null, sid ?? null)?.session as
      string | undefined
  }
  trimTurnActivity(session: string, turn: number, seqs: readonly number[]) {
    if (!seqs.length) return
    let latest: number | undefined
    this.transaction(() => {
      const del = this.prepare(
        'DELETE FROM turn_events WHERE session=? AND turn=? AND seq=?',
      )
      for (const seq of seqs) del.run(session, turn, seq)
      const row = this.prepare(
        'SELECT MAX(seq) AS latest FROM turn_events WHERE session=? AND turn=?',
      ).get(session, turn) as { latest: number | null } | undefined
      if (row?.latest != null) latest = Number(row.latest)
    })
    this.live.emit('frame', {
      type: 'trim',
      session,
      turn,
      seqs: [...seqs],
      latest,
    })
  }
  recordActivity(
    chat: string,
    event: Event,
    seq: number,
    target?: { session: string; turn: number },
  ) {
    const entity = timelineKey(event)
    if (entity) {
      const prior = this.prepare(
        'SELECT session,turn FROM timeline JOIN turn_events USING(seq) WHERE chat=? AND entity=?',
      ).get(chat, entity)
      if (prior && (!target || target.session === prior.session)) {
        target = { session: String(prior.session), turn: Number(prior.turn) }
      }
    }
    if (!target) {
      const session = this.linked(chat)
      if (session) this.pushActivity(chat, event, seq, session)
      return
    }
    this.prepare('INSERT OR IGNORE INTO turn_events VALUES(?,?,?)').run(
      target.session,
      target.turn,
      seq,
    )
    if (entity) {
      if (event.sessionUpdate === 'plan_removed')
        this.prepare('DELETE FROM timeline WHERE chat=? AND entity=?').run(
          chat,
          entity,
        )
      else
        this.prepare('INSERT OR IGNORE INTO timeline VALUES(?,?,?)').run(
          chat,
          entity,
          seq,
        )
    }
    this.pushActivity(chat, event, seq, target.session, target.turn)
  }
  private pushActivity(
    chat: string,
    event: Event,
    seq: number,
    session: string,
    turn?: number,
  ) {
    const child = !!event.childId || event.sessionUpdate === 'subagent_update'
    if (turn === undefined && !child) return
    const tail = child && this.replayTail(chat)
    this.live.emit('frame', {
      type: 'activity',
      session,
      chat,
      turn,
      childSeq: child
        ? tail
          ? seq - tail.cutoff + tail.ordinal
          : seq
        : undefined,
      event: { ...event, seq },
    })
  }
}
