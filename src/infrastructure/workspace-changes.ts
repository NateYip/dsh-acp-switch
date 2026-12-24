import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { Event, TurnChangedFile, TurnChangesEvent } from '../shared/events.js'

const execFileAsync = promisify(execFile)

const GIT_TIMEOUT_MS = 3_000
const GIT_MAX_BUFFER = 8 * 1024 * 1024
const MAX_FILES = 200
const MAX_INLINE_DIFF_BYTES = 128 * 1024
const MAX_TOTAL_INLINE_DIFF_BYTES = 1024 * 1024

type GitEnv = NodeJS.ProcessEnv

type GitBaseline = {
  root: string
  cwd: string
  home: string
  scratchDir: string
  beforeTree: string
  envAfter: GitEnv
  envRead: GitEnv
}

export interface TurnChangeTracker {
  finish(events: readonly Event[]): Promise<TurnChangesEvent | null>
  dispose(): Promise<void>
}

function toPosix(value: string) {
  return value.split(sep).join('/')
}

function isInside(parent: string, child: string) {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function displayPath(absolute: string, cwd: string, home: string) {
  if (isInside(cwd, absolute)) {
    return toPosix(relative(cwd, absolute)) || '.'
  }
  const relCwd = relative(cwd, absolute)
  if (!isAbsolute(relCwd) && relCwd.split(sep).filter((p) => p === '..').length <= 3) {
    return toPosix(relCwd)
  }
  if (home && isInside(home, absolute)) {
    const relHome = toPosix(relative(home, absolute))
    return relHome ? `~/${relHome}` : '~'
  }
  return toPosix(absolute)
}

function durablePath(absolute: string, cwd: string) {
  return isInside(cwd, absolute) ? toPosix(relative(cwd, absolute)) : absolute
}

async function safeRealpath(path: string) {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

async function runGit(
  args: string[],
  cwd: string,
  env?: GitEnv,
  maxBuffer = GIT_MAX_BUFFER,
): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
    timeout: GIT_TIMEOUT_MS,
    maxBuffer,
    encoding: 'buffer',
    windowsHide: true,
  })
  return stdout
}

async function gitText(args: string[], cwd: string, env?: GitEnv) {
  return (await runGit(args, cwd, env)).toString('utf8').trim()
}

async function readTreeBlob(
  tree: string,
  repoRelPath: string,
  root: string,
  env: GitEnv,
): Promise<{ kind: 'absent' } | { kind: 'oversized' } | { kind: 'binary' } | { kind: 'text'; text: string; bytes: number }> {
  const spec = `${tree}:${repoRelPath}`
  let sizeStr: string
  try {
    sizeStr = await gitText(['cat-file', '-s', spec], root, env)
  } catch {
    return { kind: 'absent' }
  }
  const size = Number(sizeStr)
  if (!Number.isFinite(size) || size > MAX_INLINE_DIFF_BYTES) {
    return { kind: 'oversized' }
  }
  const buf = await runGit(['cat-file', '-p', spec], root, env, MAX_INLINE_DIFF_BYTES + 4096)
  if (buf.includes(0)) return { kind: 'binary' }
  return { kind: 'text', text: buf.toString('utf8'), bytes: buf.byteLength }
}

function splitLines(text: string | null | undefined): string[] {
  if (!text) return []
  const lines = text.split(/\r?\n/)
  if (lines.length && lines.at(-1) === '') lines.pop()
  return lines
}

// Fast line-change counter for ACP tool diff blocks when git numstat is unavailable.
export function countLineChanges(
  oldText: string | null | undefined,
  newText: string | null | undefined,
): { added: number; deleted: number } {
  const a = splitLines(oldText)
  const b = splitLines(newText)
  if (!a.length) return { added: b.length, deleted: 0 }
  if (!b.length) return { added: 0, deleted: a.length }

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--
    endB--
  }
  const sliceA = a.slice(start, endA + 1)
  const sliceB = b.slice(start, endB + 1)
  if (!sliceA.length && !sliceB.length) return { added: 0, deleted: 0 }

  // Use exact LCS for bounded middle regions; fall back to multiset estimate on huge diffs.
  if (sliceA.length * sliceB.length <= 250_000) {
    const m = sliceA.length
    const n = sliceB.length
    let prev = new Uint32Array(n + 1)
    let curr = new Uint32Array(n + 1)
    for (let i = 1; i <= m; i++) {
      curr.fill(0)
      const lineA = sliceA[i - 1]
      for (let j = 1; j <= n; j++) {
        if (lineA === sliceB[j - 1]) curr[j] = prev[j - 1]! + 1
        else curr[j] = Math.max(prev[j]!, curr[j - 1]!)
      }
      ;[prev, curr] = [curr, prev]
    }
    const lcs = prev[n]!
    return { added: n - lcs, deleted: m - lcs }
  }

  const freq = new Map<string, number>()
  for (const line of sliceA) freq.set(line, (freq.get(line) ?? 0) + 1)
  let shared = 0
  for (const line of sliceB) {
    const count = freq.get(line) ?? 0
    if (count > 0) {
      shared++
      freq.set(line, count - 1)
    }
  }
  return { added: sliceB.length - shared, deleted: sliceA.length - shared }
}

type NumstatRow = {
  path: string
  added: number
  deleted: number
  binary: boolean
}

function parseNumstatZ(buf: Buffer): NumstatRow[] {
  const parts = buf.toString('utf8').split('\0')
  const rows: NumstatRow[] = []
  for (const entry of parts) {
    if (!entry) continue
    const tab1 = entry.indexOf('\t')
    if (tab1 < 0) continue
    const tab2 = entry.indexOf('\t', tab1 + 1)
    if (tab2 < 0) continue
    const addRaw = entry.slice(0, tab1)
    const delRaw = entry.slice(tab1 + 1, tab2)
    const filePath = entry.slice(tab2 + 1)
    if (!filePath) continue
    const binary = addRaw === '-' || delRaw === '-'
    rows.push({
      path: filePath,
      added: binary ? 0 : Number(addRaw) || 0,
      deleted: binary ? 0 : Number(delRaw) || 0,
      binary,
    })
  }
  return rows
}

function canonicalPathSync(target: string) {
  const abs = resolve(target)
  let current = abs
  const tail: string[] = []
  while (true) {
    try {
      const real = realpathSync(current)
      return tail.length ? join(real, ...tail.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return abs
      tail.push(relative(parent, current))
      current = parent
    }
  }
}

function normalizeEventPath(raw: string, cwd: string) {
  return canonicalPathSync(isAbsolute(raw) ? raw : resolve(cwd, raw))
}

export function collectEventChanges(
  cwd: string,
  events: readonly Event[],
  home = homedir(),
): Map<string, TurnChangedFile> {
  const realCwd = canonicalPathSync(cwd)
  const realHome = canonicalPathSync(home)
  type Acc = {
    absolute: string
    hasDiff: boolean
    oldText: string | null
    newText: string | null
  }
  const byAbs = new Map<string, Acc>()
  const tools = new Map<string, string | null | undefined>()

  for (const event of events) {
    if (event.sessionUpdate !== 'tool_call' && event.sessionUpdate !== 'tool_call_update') {
      continue
    }
    const kind = event.kind ?? tools.get(event.toolCallId)
    if (event.kind !== undefined) tools.set(event.toolCallId, event.kind)

    for (const item of event.content ?? []) {
      if (item.type !== 'diff' || !item.path) continue
      const absolute = normalizeEventPath(item.path, realCwd)
      const existing = byAbs.get(absolute)
      if (!existing) {
        byAbs.set(absolute, {
          absolute,
          hasDiff: true,
          oldText: item.oldText ?? null,
          newText: item.newText ?? '',
        })
      } else {
        if (!existing.hasDiff) {
          existing.hasDiff = true
          existing.oldText = item.oldText ?? null
        }
        existing.newText = item.newText ?? ''
      }
    }

    if (kind === 'edit' || kind === 'delete' || kind === 'move') {
      for (const loc of event.locations ?? []) {
        if (!loc.path) continue
        const absolute = normalizeEventPath(loc.path, realCwd)
        if (!byAbs.has(absolute)) {
          byAbs.set(absolute, {
            absolute,
            hasDiff: false,
            oldText: null,
            newText: null,
          })
        }
      }
    }
  }

  let budget = MAX_TOTAL_INLINE_DIFF_BYTES
  const result = new Map<string, TurnChangedFile>()
  for (const acc of byAbs.values()) {
    const file: TurnChangedFile = {
      path: durablePath(acc.absolute, realCwd),
      display: displayPath(acc.absolute, realCwd, realHome),
      added: 0,
      deleted: 0,
    }
    if (acc.hasDiff) {
      if (acc.oldText === acc.newText) continue
      const counts = countLineChanges(acc.oldText, acc.newText)
      file.added = counts.added
      file.deleted = counts.deleted
      const size =
        Buffer.byteLength(acc.oldText ?? '', 'utf8') +
        Buffer.byteLength(acc.newText ?? '', 'utf8')
      if (size <= MAX_INLINE_DIFF_BYTES * 2 && size <= budget) {
        file.oldText = acc.oldText
        file.newText = acc.newText
        budget -= size
      } else {
        file.oversized = true
      }
    }
    result.set(acc.absolute, file)
  }
  return result
}

async function captureGitBaseline(cwd: string): Promise<GitBaseline | null> {
  const realCwd = await safeRealpath(cwd)
  let root: string
  let commonDirRaw: string
  try {
    root = await safeRealpath(await gitText(['rev-parse', '--show-toplevel'], realCwd))
    commonDirRaw = await gitText(['rev-parse', '--git-common-dir'], realCwd)
  } catch {
    return null
  }
  const commonDir = await safeRealpath(
    isAbsolute(commonDirRaw) ? commonDirRaw : resolve(realCwd, commonDirRaw),
  )
  const scratchDir = await mkdtemp(join(tmpdir(), 'acp-changes-'))
  try {
    const objectsDir = join(scratchDir, 'objects')
    await mkdir(objectsDir, { recursive: true })
    const baseEnv: GitEnv = {
      GIT_OBJECT_DIRECTORY: objectsDir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(commonDir, 'objects'),
    }
    const envBefore: GitEnv = { ...baseEnv, GIT_INDEX_FILE: join(scratchDir, 'index-before') }
    const envAfter: GitEnv = { ...baseEnv, GIT_INDEX_FILE: join(scratchDir, 'index-after') }
    await runGit(['add', '-A', '--', '.'], root, envBefore)
    const beforeTree = await gitText(['write-tree'], root, envBefore)
    return {
      root,
      cwd: realCwd,
      home: await safeRealpath(homedir()),
      scratchDir,
      beforeTree,
      envAfter,
      envRead: baseEnv,
    }
  } catch {
    await rm(scratchDir, { recursive: true, force: true }).catch(() => {})
    return null
  }
}

export async function startTurnChanges(cwd: string): Promise<TurnChangeTracker> {
  const realCwd = await safeRealpath(cwd)
  const home = await safeRealpath(homedir())
  let baseline = await captureGitBaseline(realCwd)
  let finished = false

  const dispose = async () => {
    const target = baseline
    baseline = null
    if (target) {
      await rm(target.scratchDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  return {
    async finish(events) {
      if (finished) return null
      finished = true
      const base = baseline
      baseline = null
      const merged = new Map<string, TurnChangedFile>()
      let inlineBudget = MAX_TOTAL_INLINE_DIFF_BYTES

      try {
        if (base) {
          await runGit(['add', '-A', '--', '.'], base.root, base.envAfter)
          const afterTree = await gitText(['write-tree'], base.root, base.envAfter)
          if (afterTree !== base.beforeTree) {
            const raw = await runGit(
              ['diff-tree', '-r', '--no-renames', '--numstat', '-z', base.beforeTree, afterTree],
              base.root,
              base.envRead,
            )
            const rows = parseNumstatZ(raw)
            for (const row of rows) {
              const absolute = resolve(base.root, row.path)
              const file: TurnChangedFile = {
                path: durablePath(absolute, base.cwd),
                display: displayPath(absolute, base.cwd, base.home),
                added: row.added,
                deleted: row.deleted,
                ...(row.binary ? { binary: true } : {}),
              }
              if (!row.binary && merged.size < MAX_FILES && inlineBudget > 0) {
                const [before, after] = await Promise.all([
                  readTreeBlob(base.beforeTree, row.path, base.root, base.envRead),
                  readTreeBlob(afterTree, row.path, base.root, base.envRead),
                ])
                if (before.kind === 'binary' || after.kind === 'binary') {
                  file.binary = true
                  file.added = 0
                  file.deleted = 0
                } else if (before.kind === 'oversized' || after.kind === 'oversized') {
                  file.oversized = true
                } else {
                  const bytes =
                    (before.kind === 'text' ? before.bytes : 0) +
                    (after.kind === 'text' ? after.bytes : 0)
                  if (bytes <= inlineBudget) {
                    file.oldText = before.kind === 'text' ? before.text : null
                    file.newText = after.kind === 'text' ? after.text : null
                    inlineBudget -= bytes
                  } else {
                    file.oversized = true
                  }
                }
              }
              merged.set(absolute, file)
            }
          }
        }
      } catch {
        // Git snapshot diff failed; fall through to event-derived file changes.
      } finally {
        if (base) {
          await rm(base.scratchDir, { recursive: true, force: true }).catch(() => {})
        }
      }

      // Supplement with ACP tool diffs / edit locations not covered by git
      // (non-git workspaces, gitignored files, or paths outside the repo).
      const fromEvents = collectEventChanges(realCwd, events, home)
      for (const [abs, file] of fromEvents) {
        const canonical = await safeRealpath(abs)
        if (!merged.has(abs) && !merged.has(canonical)) {
          merged.set(canonical, file)
        }
      }

      if (!merged.size) return null
      const all = [...merged.values()].sort((a, b) => a.display.localeCompare(b.display))
      const files = all.slice(0, MAX_FILES)
      return {
        sessionUpdate: 'turn_changes',
        cwd,
        files,
        total: all.length,
        added: all.reduce((sum, f) => sum + f.added, 0),
        deleted: all.reduce((sum, f) => sum + f.deleted, 0),
      }
    },
    dispose,
  }
}
