import type { DatabaseSync } from 'node:sqlite'
import type {
  BranchPoint,
  Delivery,
  Entry,
  HistorySource,
  Journal,
  LateActivity,
} from './index.js'

/** The host owns the connection. This view also accepts a read-only database. */
export class SqliteHistory implements HistorySource {
  constructor(
    protected readonly db: DatabaseSync,
    readonly scope: string,
  ) {
    if (!scope) throw new Error('Missing conversation scope')
  }

  protected checkActive() {
    if (
      this.db
        .prepare('SELECT 1 FROM acp_handoff_retired WHERE scope=?')
        .get(this.scope)
    )
      throw new Error('Retired conversation branch')
  }

  revision() {
    this.checkActive()
    return Number(
      this.db
        .prepare(
          'SELECT COALESCE(MAX(seq),0) AS revision FROM acp_handoff_entries WHERE scope=?',
        )
        .get(this.scope)!.revision,
    )
  }

  read(after: number, limit: number): Entry[] {
    this.checkActive()
    return this.db
      .prepare(
        'SELECT data FROM acp_handoff_entries WHERE scope=? AND seq>? ORDER BY seq LIMIT ?',
      )
      .all(this.scope, after, limit)
      .map((row) => JSON.parse(String(row.data)))
  }
}

export class SqliteJournal extends SqliteHistory implements Journal {
  constructor(db: DatabaseSync, scope: string) {
    super(db, scope)
    db.exec(`
      CREATE TABLE IF NOT EXISTS acp_handoff_entries (
        scope TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, origin TEXT,
        PRIMARY KEY (scope, seq)
      );
      CREATE TABLE IF NOT EXISTS acp_handoff_retired(scope TEXT PRIMARY KEY, replacement TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS acp_handoff_commits (
        scope TEXT NOT NULL, delivery TEXT NOT NULL, event TEXT NOT NULL, target TEXT, seq INTEGER NOT NULL,
        PRIMARY KEY (scope,delivery,event)
      );
      CREATE INDEX IF NOT EXISTS acp_handoff_cuts ON acp_handoff_commits(scope,seq);
      CREATE TABLE IF NOT EXISTS acp_handoff_positions (
        scope TEXT NOT NULL, target TEXT NOT NULL, seq INTEGER NOT NULL,
        PRIMARY KEY (scope, target)
      );
      CREATE TABLE IF NOT EXISTS acp_handoff_pending (
        scope TEXT PRIMARY KEY, id TEXT NOT NULL, target TEXT NOT NULL, revision INTEGER NOT NULL,
        replay_key TEXT
      );
    `)
  }

  outstanding(): Delivery | undefined {
    this.checkActive()
    const row = this.db
      .prepare(
        'SELECT id,target,revision,replay_key FROM acp_handoff_pending WHERE scope=?',
      )
      .get(this.scope)
    if (!row) return
    return {
      id: String(row.id),
      target: String(row.target),
      revision: Number(row.revision),
      replayKey: row.replay_key === null ? undefined : String(row.replay_key),
    }
  }

  since(target: string) {
    this.checkActive()
    const row = this.db
      .prepare(
        `SELECT
          (SELECT COALESCE(MAX(seq),0) FROM acp_handoff_entries WHERE scope=?) AS revision,
          (SELECT seq FROM acp_handoff_positions WHERE scope=? AND target=?) AS position`,
      )
      .get(this.scope, this.scope, target)!
    const revision = Number(row.revision)
    const after = Number(row.position ?? 0)
    const entries = this.db
      .prepare(
        `SELECT seq,data FROM acp_handoff_entries
      WHERE scope=? AND seq>? AND seq<=? AND origin IS NOT ? ORDER BY seq`,
      )
      .all(this.scope, after, revision, target)
      .map((row) => ({
        ...(JSON.parse(String(row.data)) as Entry),
        seq: Number(row.seq),
      }))
    return { revision, entries }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  reserve({ id, target, revision, replayKey }: Delivery) {
    this.transaction(() => {
      if (this.outstanding()) throw new Error('Unresolved delivery')
      if (revision !== this.revision())
        throw new Error('Stale conversation revision')
      this.db
        .prepare('INSERT INTO acp_handoff_pending VALUES(?,?,?,?,?)')
        .run(this.scope, id, target, revision, replayKey ?? null)
    })
  }

  private append(
    delivery: string,
    target: string,
    event: string,
    entries: readonly Entry[],
  ) {
    const insert = this.db.prepare(
      'INSERT INTO acp_handoff_entries VALUES(?,?,?,?)',
    )
    let seq = this.revision()
    for (const entry of entries)
      insert.run(this.scope, ++seq, JSON.stringify(entry), target)
    this.db
      .prepare('INSERT INTO acp_handoff_commits VALUES(?,?,?,?,?)')
      .run(this.scope, delivery, event, target, seq)
  }

  settle(id: string, entries: readonly Entry[] | null) {
    this.transaction(() => {
      const delivery = this.outstanding()
      if (!delivery || delivery.id !== id) throw new Error('Stale delivery')
      this.db
        .prepare('DELETE FROM acp_handoff_pending WHERE scope=?')
        .run(this.scope)
      if (entries === null) return
      this.append(id, delivery.target, '', entries)
      this.db
        .prepare('INSERT OR REPLACE INTO acp_handoff_positions VALUES(?,?,?)')
        .run(this.scope, delivery.target, delivery.revision)
    })
  }

  appendLate({ deliveryId, target, eventId, entries }: LateActivity) {
    return this.transaction(() => {
      this.checkActive()
      const commit = this.db.prepare(
        'SELECT target FROM acp_handoff_commits WHERE scope=? AND delivery=? AND event=?',
      )
      if (
        !eventId ||
        !entries.length ||
        commit.get(this.scope, deliveryId, '')?.target !== target
      )
        throw new Error('Unverified late activity')
      if (commit.get(this.scope, deliveryId, eventId)) return false
      this.append(deliveryId, target, eventId, entries)
      return true
    })
  }

  /** Host-only crash recovery. Old grants must never follow this pointer. */
  replacementScope(): string | undefined {
    const row = this.db
      .prepare('SELECT replacement FROM acp_handoff_retired WHERE scope=?')
      .get(this.scope)
    return row ? String(row.replacement) : undefined
  }

  branch(point: BranchPoint, mode: 'fork' | 'rollback'): SqliteJournal {
    const scope = crypto.randomUUID()
    this.transaction(() => {
      if (this.outstanding()) throw new Error('Unresolved delivery')
      if (
        point.version !== 1 ||
        point.scope !== this.scope ||
        !Number.isSafeInteger(point.revision) ||
        (point.revision !== 0 &&
          !this.db
            .prepare(
              'SELECT 1 FROM acp_handoff_commits WHERE scope=? AND seq=?',
            )
            .get(this.scope, point.revision))
      )
        throw new Error('Invalid branch point')
      // Copy only committed shared records, never target positions or old receipts.
      this.db
        .prepare(
          `INSERT INTO acp_handoff_entries(scope,seq,data)
        SELECT ?,seq,data FROM acp_handoff_entries WHERE scope=? AND seq<=?`,
        )
        .run(scope, this.scope, point.revision)
      this.db
        .prepare("INSERT INTO acp_handoff_commits VALUES(?,'','',NULL,?)")
        .run(scope, point.revision)
      if (mode === 'rollback')
        this.db
          .prepare('INSERT INTO acp_handoff_retired VALUES(?,?)')
          .run(this.scope, scope)
    })
    return new SqliteJournal(this.db, scope)
  }
}
