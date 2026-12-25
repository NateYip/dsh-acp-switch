import { History } from '@acp-switch/core/history'
import { serveHistory } from '@acp-switch/core/mcp'
import { SqliteHistory } from '@acp-switch/core/sqlite'
import { DatabaseSync } from 'node:sqlite'

// Fixture only: a dedicated temporary database with just this room's shared records.
// Never pass a host's private database to a process launched by an agent.
const db = new DatabaseSync(process.argv[2], { readOnly: true })
const grant = db.prepare('SELECT enabled FROM example_grant')
const history = new History(
  new SqliteHistory(db, 'room'),
  () => grant.get()?.enabled === 1,
)
await serveHistory(history)
