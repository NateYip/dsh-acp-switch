import type { DatabaseSync } from 'node:sqlite'
import type { Entry, Journal } from './index.js'

/** The host owns the connection and assigns an authorized, branch-specific scope. */
export class SqliteJournal implements Journal {
  constructor(
    private readonly db: DatabaseSync,
    private readonly scope: string,
  ) {
    if (!scope) throw new Error('Missing conversation scope')
    db.exec(`
      CREATE TABLE IF NOT EXISTS acp_handoff_entries (
        scope TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (scope, seq)
      );
      CREATE TABLE IF NOT EXISTS acp_handoff_positions (
        scope TEXT NOT NULL, target TEXT NOT NULL, seq INTEGER NOT NULL,
        PRIMARY KEY (scope, target)
      );
    `)
  }

  private revision() {
    return Number(
      this.db
        .prepare(
          'SELECT COALESCE(MAX(seq),0) AS revision FROM acp_handoff_entries WHERE scope=?',
        )
        .get(this.scope)!.revision,
    )
  }

  since(target: string) {
    const row = this.db
      .prepare(
        `SELECT
          (SELECT COALESCE(MAX(seq),0) FROM acp_handoff_entries WHERE scope=?) AS revision,
          (SELECT seq FROM acp_handoff_positions WHERE scope=? AND target=?) AS position`,
      )
      .get(this.scope, this.scope, target)!
    const revision = Number(row.revision)
    const after = Number(row.position ?? 0)
    return { revision, entries: this.read(after, revision - after) }
  }

  commit(target: string, revision: number, entries: readonly Entry[]) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (revision !== this.revision())
        throw new Error('Stale conversation revision')
      const insert = this.db.prepare(
        'INSERT INTO acp_handoff_entries VALUES(?,?,?)',
      )
      let seq = revision
      for (const entry of entries)
        insert.run(this.scope, ++seq, JSON.stringify(entry))
      this.db
        .prepare('INSERT OR REPLACE INTO acp_handoff_positions VALUES(?,?,?)')
        .run(this.scope, target, seq)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  read(after: number, limit: number): Entry[] {
    return this.db
      .prepare(
        'SELECT data FROM acp_handoff_entries WHERE scope=? AND seq>? ORDER BY seq LIMIT ?',
      )
      .all(this.scope, after, limit)
      .map((row) => JSON.parse(String(row.data)))
  }
}
