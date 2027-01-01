import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildIssueUrl,
  createLogger,
  DEFAULT_MAX_ENTRIES,
  sanitizeValue,
} from '@acp-switch/log'

test('defaults to retaining at most 1000 entries and compacts on disk', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-log-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'diagnostics.log')
  const logger = createLogger({ file })
  assert.equal(logger.maxEntries, DEFAULT_MAX_ENTRIES)
  assert.equal(DEFAULT_MAX_ENTRIES, 1000)

  for (let i = 1; i <= 1250; i++) {
    logger.info('acp', 'tick', `msg-${i}`, { index: i })
  }

  const recent = logger.entries()
  assert.equal(recent.length, 1000)
  assert.equal(recent[0].message, 'msg-251')
  assert.equal(recent.at(-1)?.message, 'msg-1250')

  const diskLines = readFileSync(file, 'utf8').trim().split('\n')
  assert.ok(diskLines.length <= 1200)

  const reloaded = createLogger({ file })
  assert.equal(reloaded.entries().length, 1000)
  assert.equal(reloaded.entries()[0].message, 'msg-251')
  assert.equal(reloaded.entries().at(-1)?.message, 'msg-1250')

  reloaded.clear()
  assert.equal(reloaded.entries().length, 0)
  assert.equal(readFileSync(file, 'utf8'), '')
})

test('redacts secrets, sensitive keys, home directory, long strings and cycles', () => {
  const homeDir = '/Users/alice'
  const circular = { ok: true }
  circular.self = circular

  const logger = createLogger({ homeDir, maxStringLength: 80 })
  logger.error(
    'link',
    'failed',
    'Bearer super-secret-token at /Users/alice/project with sk-1234567890abcdef',
    {
      token: 'abc',
      apiKey: 'xyz',
      prompt: 'user private text',
      rawOutput: 'secret tool output',
      promptCapabilities: { image: true, audio: false },
      cwd: '/Users/alice/work',
      nested: circular,
      long: 'x'.repeat(200),
      err: Object.assign(new Error('failed at /Users/alice/file.ts'), {
        code: 'EACCES',
      }),
    },
  )

  const [entry] = logger.entries()
  assert.doesNotMatch(entry.message, /super-secret-token|alice|sk-123456/)
  assert.match(entry.message, /\[REDACTED\]/)
  assert.match(entry.message, /~\/project/)
  assert.equal(entry.data?.token, '[REDACTED]')
  assert.equal(entry.data?.apiKey, '[REDACTED]')
  assert.equal(entry.data?.prompt, '[REDACTED]')
  assert.equal(entry.data?.rawOutput, '[REDACTED]')
  assert.deepEqual(entry.data?.promptCapabilities, {
    image: true,
    audio: false,
  })
  assert.equal(entry.data?.cwd, '~/work')
  assert.equal(entry.data?.nested.self, '[Circular]')
  assert.match(String(entry.data?.long), /…\[truncated\]$/)
  assert.deepEqual(entry.data?.err, {
    name: 'Error',
    code: 'EACCES',
    message: 'failed at ~/file.ts',
  })

  assert.deepEqual(sanitizeValue({ secret: '123' }), { secret: '[REDACTED]' })
})

test('tolerates corrupted lines on disk and unwritable paths without throwing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acp-log-bad-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'diagnostics.log')
  writeFileSync(
    file,
    'not-json\n{"ts":"2027-01-01T00:00:00.000Z","level":"info","scope":"boot","event":"ok"}\n{"broken":true}\n',
  )
  const logger = createLogger({ file })
  assert.equal(logger.entries().length, 1)
  assert.equal(logger.entries()[0].event, 'ok')

  // Attempting to write into a directory path as a file should not throw.
  const broken = createLogger({ file: dir })
  broken.error('io', 'write', 'still safe in memory')
  assert.equal(broken.entries().length, 1)
})

test('buildIssueUrl formats environment and bounds body length', () => {
  const logger = createLogger()
  const scoped = logger.child('adapter')
  for (let i = 0; i < 60; i++) {
    scoped.warn('modalities', `event-${i}-` + 'a'.repeat(80), { i })
  }
  const url = buildIssueUrl({
    repository: 'https://github.com/NateYip/dsh-acp-switch',
    title: '[Bug]: ',
    environment: { plugin: '1.10.0', node: 'v22.19.0' },
    entries: logger.entries(),
    maxBodyLength: 1500,
    locale: 'zh',
  })
  const parsed = new URL(url)
  assert.equal(
    parsed.origin + parsed.pathname,
    'https://github.com/NateYip/dsh-acp-switch/issues/new',
  )
  const body = parsed.searchParams.get('body') ?? ''
  assert.ok(body.length <= 1500)
  assert.match(body, /1\.10\.0/)
  assert.match(body, /event-59/)
  assert.match(body, /复制诊断日志/)
})
