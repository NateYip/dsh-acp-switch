import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Storage } from '../src/infrastructure/storage/index.js'
import {
  Suggestions,
  discover,
  addPreset,
} from '../src/infrastructure/discovery.js'
import { parseCommand, formatCommand, search } from '../src/shared/command.js'

test('one-line argv survives editing without invoking a shell', () => {
  const data = {
    command: '/Applications/Test Agent/bin/test',
    args: ['--acp', 'dir with spaces', '"x"', '', '$HOME', 'a\\b'],
  }
  assert.deepEqual(parseCommand(formatCommand(data)), data)
  assert.deepEqual(parseCommand("test 'a b' --acp"), {
    command: 'test',
    args: ['a b', '--acp'],
  })
  assert.throws(() => parseCommand('cmd | sh'))
  assert.throws(() => parseCommand("cmd 'open"))
})

test('a CLI is not necessarily its ACP adapter; discovery and saving never launch it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-preset-'))
  const marker = join(dir, 'launched')
  for (const name of ['npx', 'codebuddy', 'codex', 'opencode', 'claude']) {
    writeFileSync(join(dir, name), '#!/bin/sh\ntouch "' + marker + '"\n', {
      mode: 0o700,
    })
  }
  const db = new Storage(dir)
  t.after(() => db.close())
  const list = await discover([], [dir])
  const cb = search(list, 'Code Buddy')[0]
  assert.equal(cb.local, true)
  assert.equal(cb.command, join(dir, 'codebuddy'))
  assert.deepEqual(cb.args, ['--acp'])
  assert.equal(search(list, 'opencode').length, 1)
  const codex = search(list, 'codex')[0]
  assert.equal(codex.local, false)
  assert.equal(codex.base, 'codex')
  assert.equal(codex.command, join(dir, 'npx'))
  assert.match(codex.args[1], /^@agentclientprotocol\/codex-acp@\d+\./)
  const req = { registryId: cb.id, command: cb.command!, args: cb.args }
  await assert.rejects(addPreset(db, { ...req, args: ['--other'] }, [dir]))
  const saved = await addPreset(db, req, [dir])
  assert.equal((await addPreset(db, req, [dir])).id, saved.id)
  assert.equal(
    (await discover(db.agents, [dir])).find((a) => a.id === cb.id)?.installed,
    saved.id,
  )
  assert.equal(db.agents.length, 1)
  assert.equal(existsSync(marker), false)
})

test('native tool proposes a session-scoped preset without storing credentials or commands', async () => {
  const db = { agents: [] }
  const proposals = new Suggestions(db)
  const tool = proposals.tool()
  const exec = {
    agent: { id: 'one', session: { header: {} } },
    signal: new AbortController().signal,
  }
  await tool.execute({ action: 'search', query: 'Codex' }, exec)
  assert.equal(proposals.get('one'), null)
  const result = await tool.execute({ action: 'propose', query: 'Codex' }, exec)
  assert.equal(JSON.parse(result).review, true)
  assert.equal(result.includes('command'), false)
  const proposal = proposals.get('one')
  assert(proposal)
  assert.equal(proposal.registryId, 'codex-acp')
  assert.equal(proposals.get('two'), null)
  assert.deepEqual(db.agents, [])
  proposals.dismiss('one', 'stale')
  assert.equal(proposals.get('one'), proposal)
  proposals.dismiss('one', proposal.id)
  assert.equal(proposals.get('one'), null)
  await assert.rejects(
    tool.execute(
      { action: 'propose', query: 'X' },
      { ...exec, signal: AbortSignal.abort() },
    ),
  )
})

test('loading a new remote snapshot does not erase native events or duplicate replay', (t) => {
  const db = new Storage(mkdtempSync(join(tmpdir(), 'acp-history-')))
  t.after(() => db.close())
  const { id } = db.create('a', '/', 'session')
  db.append(id, { sessionUpdate: 'notice', message: 'local' })
  db.restore(id, [{ sessionUpdate: 'notice', message: 'replay' }], true)
  db.append(id, { sessionUpdate: 'notice', message: 'later' })
  assert.deepEqual(
    db.history(id).map((e) => ('message' in e ? e.message : undefined)),
    ['replay', 'later'],
  )
  assert.deepEqual(
    db.history(id, 1).map((e) => ('message' in e ? e.message : undefined)),
    ['later'],
  )
  assert.deepEqual(
    db.events(id).map((e) => ('message' in e ? e.message : undefined)),
    ['local', 'later'],
  )
})
