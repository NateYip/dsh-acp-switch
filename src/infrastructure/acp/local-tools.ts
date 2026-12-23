import { isAbsolute } from 'node:path'
import { spawn } from 'node:child_process'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import {
  RequestError,
  type ClientApp,
  type CreateTerminalRequest,
  type TerminalExitStatus,
} from '@agentclientprotocol/sdk'
import type { Link } from './link.js'
import type { LocalRequest } from '../../shared/events.js'
import { check } from '../../shared/check.js'
import { TerminalOutput } from './terminal-output.js'
import { formatCommand } from '../../shared/command.js'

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
      'cwd' | 'children' | 'accepts' | 'questions' | 'update' | 'touch'
    >,
  ) {}
  private async approve(p: LocalRequest, signal: AbortSignal) {
    if (
      !this.link.accepts(p.sessionId) ||
      ('path' in p ? !isAbsolute(p.path) : p.cwd && !isAbsolute(p.cwd))
    )
      throw RequestError.invalidParams()
    this.link.touch(p.sessionId)
    const result = await this.link.questions
      .ask('local', p, signal)
      .finally(() => this.link.touch(p.sessionId))
    check(
      result.action === 'accept' &&
        !signal.aborted &&
        this.link.accepts(p.sessionId),
      'error.notApproved',
    )
  }
  private terminal(p: { sessionId: string; terminalId: string }) {
    const t = this.terminals.get(p.terminalId)
    if (!t || t.sid !== p.sessionId || !this.link.accepts(t.sid))
      throw RequestError.invalidParams()
    return t
  }
  register(app: ClientApp) {
    app
      .onRequest('fs/read_text_file', async ({ method, params: p, signal }) => {
        await this.approve({ ...p, method }, signal)
        const s = await stat(p.path)
        check(s.isFile() && s.size <= 1024 ** 2, 'error.fileSize')
        const lines = (await readFile(p.path, 'utf8')).split('\n'),
          start = (p.line ?? 1) - 1
        return {
          content: lines
            .slice(start, p.limit == null ? undefined : start + p.limit)
            .join('\n'),
        }
      })
      .onRequest(
        'fs/write_text_file',
        async ({ method, params: p, signal }) => {
          await this.approve({ ...p, method }, signal)
          await writeFile(p.path, p.content)
        },
      )
      .onRequest('terminal/create', async ({ method, params: p, signal }) => {
        const cwd = p.cwd ?? this.link.children.cwd(p.sessionId, this.link.cwd)
        await this.approve({ ...p, cwd, method }, signal)
        return this.start({ ...p, cwd })
      })
      .onRequest('terminal/output', ({ params }) => {
        const t = this.terminal(params)
        return { ...t.output.snapshot(), exitStatus: t.exit }
      })
      .onRequest(
        'terminal/wait_for_exit',
        ({ params }) => this.terminal(params).done,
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
  }
  close(sid?: string) {
    for (const [id, t] of this.terminals)
      if (!sid || t.sid === sid) this.release(id, t)
  }
}
