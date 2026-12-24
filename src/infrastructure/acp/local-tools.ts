import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { spawn } from 'node:child_process'
import { readFile, realpath, writeFile, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import {
  RequestError,
  type ClientApp,
  type CreateTerminalRequest,
  type TerminalExitStatus,
} from '@agentclientprotocol/sdk'
import type { Link } from './link.js'
import type { LocalRequest } from '../../shared/events.js'
import { check, codeOf } from '../../shared/check.js'
import { TerminalOutput } from './terminal-output.js'
import { formatCommand } from '../../shared/command.js'

const SENSITIVE_WRITE =
  /(?:^|[\\/])(?:\.git[\\/](?:hooks(?:[\\/]|$)|config$)|\.(?:vscode|cursor|claude|codex|dsh)(?:[\\/]|$)|\.mcp\.json$|mcp\.json$|agents\.json$)/i

async function resolveNearest(target: string): Promise<string> {
  const parts: string[] = []
  let current = resolve(target)
  for (;;) {
    try {
      const base = await realpath(current)
      return parts.length ? join(base, ...parts.reverse()) : base
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(target)
      parts.push(current.slice(parent.length).replace(/^[\\/]+/, ''))
      current = parent
    }
  }
}

async function withinRoots(target: string, roots: string[]): Promise<boolean> {
  const resolved = await resolveNearest(target)
  for (const root of roots) {
    const base = await realpath(root).catch(() => resolve(root))
    const prefix = base.endsWith(sep) ? base : base + sep
    if (resolved === base || resolved.startsWith(prefix)) return true
  }
  return false
}

interface Terminal {
  sid: string
  output: TerminalOutput
  stop: () => void
  done: Promise<TerminalExitStatus>
  exit?: TerminalExitStatus
  timer?: NodeJS.Timeout
  command: string
  cwd: string
}
export class LocalTools {
  terminals = new Map<string, Terminal>()
  constructor(
    private link: Pick<
      Link,
      | 'cwd'
      | 'agent'
      | 'children'
      | 'accepts'
      | 'questions'
      | 'update'
      | 'touch'
      | 'idle'
    >,
  ) {}
  hasActive() {
    for (const terminal of this.terminals.values())
      if (!terminal.exit) return true
    return false
  }
  private async approve(p: LocalRequest, signal: AbortSignal) {
    if (
      !this.link.accepts(p.sessionId) ||
      ('path' in p ? !isAbsolute(p.path) : p.cwd && !isAbsolute(p.cwd))
    )
      throw RequestError.invalidParams()
    if (signal.aborted) throw RequestError.requestCancelled()
    const target = 'path' in p ? p.path : p.cwd || this.link.cwd
    const roots = this.link.children.roots(
      p.sessionId,
      this.link.cwd,
      this.link.agent?.additionalDirectories ?? [],
    )
    const outsideRoot = !(await withinRoots(target, roots))
    const sensitiveTarget =
      p.method === 'fs/write_text_file' &&
      'path' in p &&
      SENSITIVE_WRITE.test(p.path)
    this.link.touch(p.sessionId)
    const result = await this.link.questions
      .ask('local', p, signal, { outsideRoot, sensitiveTarget })
      .finally(() => this.link.touch(p.sessionId))
    if (signal.aborted) throw RequestError.requestCancelled()
    check(
      result.action === 'accept' && this.link.accepts(p.sessionId),
      'error.notApproved',
    )
  }
  private terminal(p: { sessionId: string; terminalId: string }) {
    if (!this.link.accepts(p.sessionId)) throw RequestError.invalidParams()
    const t = this.terminals.get(p.terminalId)
    if (!t || t.sid !== p.sessionId)
      throw RequestError.resourceNotFound(p.terminalId)
    this.link.idle.touch()
    return t
  }
  register(app: ClientApp) {
    // Include filesystem checks before approval and I/O after the answer.
    const tracked =
      <P, R>(handler: (params: P) => Promise<R>) =>
      (params: P) =>
        this.link.idle.run(() => handler(params))
    app
      .onRequest(
        'fs/read_text_file',
        tracked(async ({ method, params: p, signal }) => {
          await this.approve({ ...p, method }, signal)
          let s
          try {
            s = await stat(p.path)
          } catch (e) {
            if (codeOf(e) === 'ENOENT')
              throw RequestError.resourceNotFound(p.path)
            throw e
          }
          check(s.isFile() && s.size <= 1024 ** 2, 'error.fileSize')
          let raw: string
          try {
            raw = await readFile(p.path, 'utf8')
          } catch (e) {
            if (codeOf(e) === 'ENOENT')
              throw RequestError.resourceNotFound(p.path)
            throw e
          }
          const lines = raw.split('\n'),
            start = (p.line ?? 1) - 1
          return {
            content: lines
              .slice(start, p.limit == null ? undefined : start + p.limit)
              .join('\n'),
          }
        }),
      )
      .onRequest(
        'fs/write_text_file',
        tracked(async ({ method, params: p, signal }) => {
          await this.approve({ ...p, method }, signal)
          await writeFile(p.path, p.content)
        }),
      )
      .onRequest(
        'terminal/create',
        tracked(async ({ method, params: p, signal }) => {
          const cwd =
            p.cwd ?? this.link.children.cwd(p.sessionId, this.link.cwd)
          await this.approve({ ...p, cwd, method }, signal)
          return this.start({ ...p, cwd })
        }),
      )
      .onRequest('terminal/output', ({ params }) => {
        const t = this.terminal(params)
        return { ...t.output.snapshot(), exitStatus: t.exit }
      })
      .onRequest(
        'terminal/wait_for_exit',
        tracked(({ params, signal }) => {
          const t = this.terminal(params)
          if (signal.aborted) throw RequestError.requestCancelled()
          return new Promise<TerminalExitStatus>((resolve, reject) => {
            const onAbort = () => reject(RequestError.requestCancelled())
            signal.addEventListener('abort', onAbort, { once: true })
            t.done.then(
              (status) => {
                signal.removeEventListener('abort', onAbort)
                resolve(status)
              },
              (err) => {
                signal.removeEventListener('abort', onAbort)
                reject(err)
              },
            )
          })
        }),
      )
      .onRequest('terminal/kill', ({ params }) => this.terminal(params).stop())
      .onRequest('terminal/release', ({ params }) =>
        this.release(params.terminalId, this.terminal(params)),
      )
  }
  start(p: CreateTerminalRequest) {
    const id = randomUUID()
    const output = new TerminalOutput(
      Math.max(0, Math.min(1024 ** 2, p.outputByteLimit ?? 65536)),
    )
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...Object.fromEntries((p.env ?? []).map((e) => [e.name, e.value])),
      PWD: p.cwd || this.link.cwd,
    }
    const child = spawn(p.command, p.args ?? [], {
      cwd: p.cwd || this.link.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const { promise, resolve } = Promise.withResolvers<TerminalExitStatus>()
    const t: Terminal = {
      sid: p.sessionId,
      command: formatCommand({ command: p.command, args: p.args ?? [] }),
      cwd: p.cwd || this.link.cwd,
      output,
      done: promise,
      stop: () => {
        if (!t.exit) child.kill('SIGKILL')
      },
    }
    this.terminals.set(id, t)
    const publish = () => {
      t.timer = undefined
      if (this.terminals.has(id))
        this.link.update(t.sid, {
          sessionUpdate: 'terminal',
          terminalId: id,
          command: t.command,
          cwd: t.cwd,
          ...output.snapshot(),
          exitStatus: t.exit,
        })
    }
    publish()
    for (const stream of ['stdout', 'stderr'] as const)
      child[stream].on('data', (chunk: Buffer) => {
        if (!this.terminals.has(id) || t.exit) return
        output.write(stream, chunk)
        t.timer ??= setTimeout(publish, 120)
      })
    const finish = (exitCode: number | null, signal: string | null) => {
      if (t.exit) return
      output.end()
      t.exit = { exitCode, signal }
      clearTimeout(t.timer)
      publish()
      resolve(t.exit)
    }
    child.once('error', () => finish(1, null))
    child.once('close', finish)
    return { terminalId: id }
  }
  private release(id: string, t: Terminal) {
    clearTimeout(t.timer)
    if (t.timer)
      this.link.update(t.sid, {
        sessionUpdate: 'terminal',
        terminalId: id,
        command: t.command,
        cwd: t.cwd,
        ...t.output.snapshot(),
        exitStatus: t.exit,
      })
    this.terminals.delete(id)
    t.stop()
    this.link.idle.touch()
  }
  close(sid?: string) {
    for (const [id, t] of this.terminals)
      if (!sid || t.sid === sid) this.release(id, t)
  }
}
