import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectEventChanges,
  countLineChanges,
  startTurnChanges,
} from '../src/infrastructure/workspace-changes.js'
import { Storage } from '../src/infrastructure/storage/index.js'
import type { Event } from '../src/shared/events.js'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim()
}

test('countLineChanges computes accurate added and deleted line counts', () => {
  assert.deepEqual(countLineChanges(null, 'a\nb\nc\n'), {
    added: 3,
    deleted: 0,
  })
  assert.deepEqual(countLineChanges('a\nb\n', null), {
    added: 0,
    deleted: 2,
  })
  assert.deepEqual(countLineChanges('a\nb\nc\n', 'a\nx\ny\nc\n'), {
    added: 2,
    deleted: 1,
  })
  assert.deepEqual(countLineChanges('same\n', 'same\n'), {
    added: 0,
    deleted: 0,
  })
})

test('startTurnChanges tracks git create, edit, delete, and binary changes without touching real index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-changes-git-'))
  try {
    git(dir, 'init')
    writeFileSync(join(dir, 'keep.txt'), 'line 1\nline 2\nline 3\n')
    writeFileSync(join(dir, 'remove.txt'), 'old 1\nold 2\n')
    writeFileSync(join(dir, '.gitignore'), 'ignored.log\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-m', 'init')

    const statusBefore = git(dir, 'status', '--porcelain')
    const tracker = await startTurnChanges(dir)

    // Edit tracked file, delete tracked file, add new text & binary files, and write gitignored file.
    writeFileSync(join(dir, 'keep.txt'), 'line 1\nline two\nline 3\nline 4\n')
    unlinkSync(join(dir, 'remove.txt'))
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/new.ts'), 'export const x = 1\nexport const y = 2\n')
    writeFileSync(join(dir, 'asset.bin'), Buffer.from([0, 1, 2, 3, 0, 255]))
    writeFileSync(join(dir, 'ignored.log'), 'secret\n')

    const acpEvents: Event[] = [
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't1',
        content: [
          {
            type: 'diff',
            path: join(dir, 'ignored.log'),
            oldText: null,
            newText: 'secret\n',
          },
        ],
      },
    ]

    const result = await tracker.finish(acpEvents)
    assert.ok(result)
    assert.equal(result.sessionUpdate, 'turn_changes')
    assert.equal(result.total, 5)
    assert.equal(result.added, 5) // keep(+2) + new.ts(+2) + ignored.log(+1)
    assert.equal(result.deleted, 3) // keep(-1) + remove(-2)

    const byDisplay = new Map(result.files.map((f) => [f.display, f]))

    const kept = byDisplay.get('keep.txt')
    assert.ok(kept)
    assert.equal(kept.added, 2)
    assert.equal(kept.deleted, 1)
    assert.equal(kept.oldText, 'line 1\nline 2\nline 3\n')
    assert.equal(kept.newText, 'line 1\nline two\nline 3\nline 4\n')

    const removed = byDisplay.get('remove.txt')
    assert.ok(removed)
    assert.equal(removed.added, 0)
    assert.equal(removed.deleted, 2)
    assert.equal(removed.oldText, 'old 1\nold 2\n')
    assert.equal(removed.newText, null)

    const added = byDisplay.get('src/new.ts')
    assert.ok(added)
    assert.equal(added.added, 2)
    assert.equal(added.deleted, 0)
    assert.equal(added.oldText, null)
    assert.equal(added.newText, 'export const x = 1\nexport const y = 2\n')

    const bin = byDisplay.get('asset.bin')
    assert.ok(bin)
    assert.equal(bin.binary, true)
    assert.equal(bin.added, 0)
    assert.equal(bin.deleted, 0)

    const ignored = byDisplay.get('ignored.log')
    assert.ok(ignored)
    assert.equal(ignored.added, 1)
    assert.equal(ignored.deleted, 0)

    // Verify real git index still has nothing staged (only unstaged working tree changes).
    const staged = git(dir, 'diff', '--cached', '--name-only')
    assert.equal(staged, '')
    assert.equal(statusBefore, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('startTurnChanges returns null when no files changed during a turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-changes-noop-'))
  try {
    git(dir, 'init')
    writeFileSync(join(dir, 'a.txt'), 'hello\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-m', 'init')

    const tracker = await startTurnChanges(dir)
    const result = await tracker.finish([])
    assert.equal(result, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('collectEventChanges merges repeated ACP diffs and handles non-git workspaces', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-changes-nongit-'))
  try {
    const tracker = await startTurnChanges(dir)
    const events: Event[] = [
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'edit-1',
        title: 'Edit app.ts',
        kind: 'edit',
        content: [
          {
            type: 'diff',
            path: 'src/app.ts',
            oldText: 'const a = 1\n',
            newText: 'const a = 2\nconst b = 3\n',
          },
        ],
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'edit-2',
        kind: 'edit',
        content: [
          {
            type: 'diff',
            path: join(dir, 'src/app.ts'),
            oldText: 'const a = 2\nconst b = 3\n',
            newText: 'const a = 2\nconst b = 4\nconst c = 5\n',
          },
        ],
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'del-1',
        title: 'Delete legacy.txt',
        kind: 'delete',
        locations: [{ path: 'legacy.txt' }],
      },
    ]

    const result = await tracker.finish(events)
    assert.ok(result)
    assert.equal(result.total, 2)
    const app = result.files.find((f) => f.display === 'src/app.ts')
    assert.ok(app)
    assert.equal(app.oldText, 'const a = 1\n')
    assert.equal(app.newText, 'const a = 2\nconst b = 4\nconst c = 5\n')
    assert.equal(app.added, 3)
    assert.equal(app.deleted, 1)

    const legacy = result.files.find((f) => f.display === 'legacy.txt')
    assert.ok(legacy)
    assert.equal(legacy.path, 'legacy.txt')

    // Standalone helper produces matching map entries.
    assert.equal(collectEventChanges(dir, events).size, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('turn_changes persists cleanly in SQLite turn_events', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-changes-db-'))
  const db = new Storage(dir)
  try {
    const chat = db.create('codex', dir, 'sid-1')
    const event: Event = {
      sessionUpdate: 'turn_changes',
      cwd: dir,
      files: [
        {
          path: 'README.md',
          display: 'README.md',
          added: 4,
          deleted: 1,
          oldText: 'old\n',
          newText: 'new\nline2\nline3\nline4\n',
        },
      ],
      total: 1,
      added: 4,
      deleted: 1,
    }
    const seq = db.append(chat.id, event)
    db.recordActivity(chat.id, event, seq, { session: 's1', turn: 3 })
    const details = db.details('s1', 3)
    assert.equal(details.length, 1)
    assert.equal(details[0]?.sessionUpdate, 'turn_changes')
    if (details[0]?.sessionUpdate === 'turn_changes') {
      assert.equal(details[0].files[0]?.display, 'README.md')
      assert.equal(details[0].added, 4)
      assert.equal(details[0].deleted, 1)
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
