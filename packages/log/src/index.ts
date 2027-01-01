import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogEntry {
  ts: string
  level: LogLevel
  scope: string
  event: string
  message?: string
  data?: Record<string, unknown>
}

export interface LoggerOptions {
  /** Local NDJSON file path. Omit for memory-only logging. */
  file?: string
  /** Maximum number of recent entries to retain (default: 1000). */
  maxEntries?: number
  /** Maximum length for individual string fields (default: 500). */
  maxStringLength?: number
  /** Extra lines allowed on disk before atomic compaction (default: 20% of maxEntries, min 100). */
  compactMargin?: number
  /** Custom clock for testing. */
  now?: () => Date
  /** Override home directory path used for path redaction. */
  homeDir?: string
}

export interface ScopedLogger {
  log(
    level: LogLevel,
    event: string,
    message?: string,
    data?: Record<string, unknown>,
  ): void
  debug(event: string, message?: string, data?: Record<string, unknown>): void
  info(event: string, message?: string, data?: Record<string, unknown>): void
  warn(event: string, message?: string, data?: Record<string, unknown>): void
  error(event: string, message?: string, data?: Record<string, unknown>): void
}

export interface Logger {
  readonly file: string | undefined
  readonly maxEntries: number
  log(
    level: LogLevel,
    scope: string,
    event: string,
    message?: string,
    data?: Record<string, unknown>,
  ): void
  debug(
    scope: string,
    event: string,
    message?: string,
    data?: Record<string, unknown>,
  ): void
  info(
    scope: string,
    event: string,
    message?: string,
    data?: Record<string, unknown>,
  ): void
  warn(
    scope: string,
    event: string,
    message?: string,
    data?: Record<string, unknown>,
  ): void
  error(
    scope: string,
    event: string,
    message?: string,
    data?: Record<string, unknown>,
  ): void
  child(scope: string): ScopedLogger
  entries(limit?: number): readonly LogEntry[]
  format(options?: { limit?: number }): string
  clear(): void
}

export const DEFAULT_MAX_ENTRIES = 1000
const DEFAULT_MAX_STRING_LENGTH = 500
const MAX_DEPTH = 4
const MAX_ARRAY_ITEMS = 20
const MAX_OBJECT_KEYS = 30
const REDACTED = '[REDACTED]'

const SENSITIVE_KEY =
  /^(?:.*(?:tokens?|secrets?|password|passwd|api[_-]?key|authorization|cookies?|credentials?|private[_-]?key|bearer|raw[_-]?input|raw[_-]?output|old[_-]?text|new[_-]?text)|prompt|content|body|stdin|stdout|stderr|diff|headers|env|data|auth)$/i

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/g,
  /\bnpm_[A-Za-z0-9]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

function sanitizeString(
  input: string,
  maxLength: number,
  home: string,
): string {
  let out = input
  if (home && home !== '/' && home.length > 1) {
    out = out.split(home).join('~')
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, REDACTED)
  }
  if (out.length > maxLength) {
    out = out.slice(0, maxLength) + '…[truncated]'
  }
  return out
}

export function sanitizeValue(
  value: unknown,
  options: { maxStringLength?: number; homeDir?: string } = {},
): unknown {
  const maxLength = options.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH
  const home = options.homeDir ?? homedir()
  const seen = new WeakSet<object>()

  function walk(current: unknown, depth: number): unknown {
    if (
      current === null ||
      current === undefined ||
      typeof current === 'boolean'
    )
      return current
    if (typeof current === 'number')
      return Number.isFinite(current) ? current : String(current)
    if (typeof current === 'bigint') return current.toString()
    if (typeof current === 'string')
      return sanitizeString(current, maxLength, home)
    if (typeof current === 'symbol' || typeof current === 'function')
      return `[${typeof current}]`
    if (current instanceof Date) return current.toISOString()
    if (current instanceof Error) {
      const code = (current as Error & { code?: unknown }).code
      return {
        name: sanitizeString(current.name || 'Error', maxLength, home),
        ...(code !== undefined
          ? { code: walk(code, depth + 1) }
          : {}),
        message: sanitizeString(current.message || '', maxLength, home),
      }
    }
    if (typeof current !== 'object') return String(current)
    if (seen.has(current)) return '[Circular]'
    if (depth >= MAX_DEPTH) return '[MaxDepth]'
    seen.add(current)
    if (Array.isArray(current)) {
      const items = current
        .slice(0, MAX_ARRAY_ITEMS)
        .map((item) => walk(item, depth + 1))
      if (current.length > MAX_ARRAY_ITEMS) {
        items.push(`…+${current.length - MAX_ARRAY_ITEMS} more`)
      }
      return items
    }
    const out: Record<string, unknown> = {}
    const entries = Object.entries(current as Record<string, unknown>)
    for (const [key, val] of entries.slice(0, MAX_OBJECT_KEYS)) {
      if (val === undefined) continue
      if (SENSITIVE_KEY.test(key)) {
        out[key] = REDACTED
        continue
      }
      out[key] = walk(val, depth + 1)
    }
    if (entries.length > MAX_OBJECT_KEYS) {
      out._truncatedKeys = entries.length - MAX_OBJECT_KEYS
    }
    return out
  }

  return walk(value, 0)
}

function isLogLevel(value: unknown): value is LogLevel {
  return (
    value === 'debug' ||
    value === 'info' ||
    value === 'warn' ||
    value === 'error'
  )
}

function parseEntry(line: string): LogEntry | null {
  if (!line.trim()) return null
  try {
    const parsed = JSON.parse(line) as Partial<LogEntry>
    if (
      typeof parsed.ts !== 'string' ||
      !isLogLevel(parsed.level) ||
      typeof parsed.scope !== 'string' ||
      typeof parsed.event !== 'string'
    )
      return null
    return {
      ts: parsed.ts,
      level: parsed.level,
      scope: parsed.scope,
      event: parsed.event,
      ...(typeof parsed.message === 'string'
        ? { message: parsed.message }
        : {}),
      ...(parsed.data &&
      typeof parsed.data === 'object' &&
      !Array.isArray(parsed.data)
        ? { data: parsed.data as Record<string, unknown> }
        : {}),
    }
  } catch {
    return null
  }
}

export function formatEntries(entries: readonly LogEntry[]): string {
  return entries
    .map((entry) => {
      const head = `${entry.ts} [${entry.level.toUpperCase()}] ${entry.scope}/${entry.event}`
      const msg = entry.message ? ` ${entry.message}` : ''
      const data =
        entry.data && Object.keys(entry.data).length
          ? ` ${JSON.stringify(entry.data)}`
          : ''
      return `${head}${msg}${data}`
    })
    .join('\n')
}

export interface IssueUrlOptions {
  repository: string
  title?: string
  environment?: Record<string, string | number | boolean | undefined>
  entries: readonly LogEntry[]
  maxBodyLength?: number
  locale?: 'zh' | 'en'
}

export function buildIssueUrl({
  repository,
  title,
  environment = {},
  entries,
  maxBodyLength = 3500,
  locale = 'zh',
}: IssueUrlOptions): string {
  const base = repository.replace(/\/+$/, '') + '/issues/new'
  const isZh = locale === 'zh'
  const envLines = Object.entries(environment)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `- ${key}: \`${value}\``)
    .join('\n')

  const intro = isZh
    ? [
        '## 问题描述',
        '<!-- 请简要描述你遇到的问题及复现步骤 -->',
        '',
        '## 环境信息',
        envLines || '- (未提供)',
        '',
        '## 最近诊断日志（已自动脱敏）',
      ].join('\n')
    : [
        '## Description',
        '<!-- Briefly describe the issue and steps to reproduce -->',
        '',
        '## Environment',
        envLines || '- (none)',
        '',
        '## Recent diagnostic logs (redacted)',
      ].join('\n')

  const selected: LogEntry[] = []
  let truncated = false
  const footerNote = isZh
    ? '\n\n> 注：因链接长度限制仅附带末尾日志，如需提供完整日志请在插件设置中点击「复制诊断日志」后粘贴到此处。'
    : '\n\n> Note: Only the trailing logs fit in the URL. Use "Copy diagnostic logs" in plugin settings to paste the full log if needed.'

  const overhead = intro.length + '\n```text\n\n```'.length + footerNote.length
  const budget = Math.max(0, maxBodyLength - overhead)
  let used = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    const line = formatEntries([entries[i]])
    const addition = (selected.length ? 1 : 0) + line.length
    if (used + addition > budget) {
      truncated = true
      break
    }
    selected.push(entries[i])
    used += addition
  }
  selected.reverse()

  const logBlock = selected.length
    ? formatEntries(selected)
    : isZh
      ? '(暂无日志)'
      : '(no logs)'
  const body =
    `${intro}\n\`\`\`text\n${logBlock}\n\`\`\`` +
    (truncated ? footerNote : '')

  const params = new URLSearchParams()
  if (title) params.set('title', title)
  params.set('body', body)
  return `${base}?${params.toString()}`
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const maxEntries = Math.max(
    1,
    Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES),
  )
  const maxStringLength = Math.max(
    32,
    Math.floor(options.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH),
  )
  const compactMargin = Math.max(
    1,
    Math.floor(
      options.compactMargin ?? Math.max(100, Math.floor(maxEntries * 0.2)),
    ),
  )
  const now = options.now ?? (() => new Date())
  const homeDir = options.homeDir ?? homedir()
  const file = options.file

  let buffer: LogEntry[] = []
  let diskLines = 0

  function ensureDir() {
    if (!file) return
    mkdirSync(dirname(file), { recursive: true })
  }

  function compact() {
    if (!file) return
    try {
      ensureDir()
      const payload = buffer.length
        ? buffer.map((item) => JSON.stringify(item)).join('\n') + '\n'
        : ''
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, file)
      diskLines = buffer.length
    } catch {
      // Never disrupt host operations when diagnostic logging fails.
    }
  }

  if (file && existsSync(file)) {
    try {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/)
      const parsed: LogEntry[] = []
      for (const line of lines) {
        const entry = parseEntry(line)
        if (entry) parsed.push(entry)
      }
      diskLines = lines.filter((line) => line.trim().length > 0).length
      buffer = parsed.slice(-maxEntries)
      if (diskLines > maxEntries + compactMargin) compact()
    } catch {
      buffer = []
      diskLines = 0
    }
  }

  function write(
    level: LogLevel,
    scope: string,
    event: string,
    message?: string,
    data?: Record<string, unknown>,
  ) {
    const cleanMessage =
      message !== undefined
        ? sanitizeString(String(message), maxStringLength, homeDir)
        : undefined
    const cleanData =
      data !== undefined
        ? (sanitizeValue(data, { maxStringLength, homeDir }) as Record<
            string,
            unknown
          >)
        : undefined
    const entry: LogEntry = {
      ts: now().toISOString(),
      level,
      scope: sanitizeString(scope, 64, homeDir),
      event: sanitizeString(event, 96, homeDir),
      ...(cleanMessage ? { message: cleanMessage } : {}),
      ...(cleanData && Object.keys(cleanData).length ? { data: cleanData } : {}),
    }
    buffer.push(entry)
    if (buffer.length > maxEntries) {
      buffer.splice(0, buffer.length - maxEntries)
    }
    if (!file) return
    try {
      ensureDir()
      appendFileSync(file, JSON.stringify(entry) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
      })
      diskLines++
      if (diskLines >= maxEntries + compactMargin) compact()
    } catch {
      // Never disrupt host operations when diagnostic logging fails.
    }
  }

  const logger: Logger = {
    file,
    maxEntries,
    log: write,
    debug: (scope, event, message, data) =>
      write('debug', scope, event, message, data),
    info: (scope, event, message, data) =>
      write('info', scope, event, message, data),
    warn: (scope, event, message, data) =>
      write('warn', scope, event, message, data),
    error: (scope, event, message, data) =>
      write('error', scope, event, message, data),
    child(scope: string): ScopedLogger {
      return {
        log: (level, event, message, data) =>
          write(level, scope, event, message, data),
        debug: (event, message, data) =>
          write('debug', scope, event, message, data),
        info: (event, message, data) =>
          write('info', scope, event, message, data),
        warn: (event, message, data) =>
          write('warn', scope, event, message, data),
        error: (event, message, data) =>
          write('error', scope, event, message, data),
      }
    },
    entries(limit = maxEntries) {
      const n = Math.max(0, Math.min(maxEntries, Math.floor(limit)))
      return n === 0 ? [] : buffer.slice(-n)
    },
    format({ limit } = {}) {
      return formatEntries(logger.entries(limit))
    },
    clear() {
      buffer = []
      compact()
    },
  }

  return logger
}
