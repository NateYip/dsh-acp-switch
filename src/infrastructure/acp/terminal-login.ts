import type { Readable } from 'node:stream'
import type { AuthMethodTerminal } from '@agentclientprotocol/sdk'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { problem, check } from '../../shared/check.js'

export interface Pty {
  output: Readable
  done: Promise<{ exitCode: number | null; signal: string | null }>
  write(data: string): Promise<void>
  resize(cols: number, rows: number): Promise<void>
  terminate(): Promise<void>
}
export interface TerminalProvider {
  spawnTerminal(spec: {
    argv: string[]
    cwd: string
    env: NodeJS.ProcessEnv
    rows: number
    cols: number
    terminalType: string
    graceMs: number
    signal: AbortSignal
  }): Promise<Pty>
}

export function canLogin(command: string) {
  return !/^(?:(?:ba|z|da|k|c|tc|fi)?sh|cmd|powershell|pwsh|ssh|wsl|env)(?:\.exe)?$|\.(?:cmd|bat|ps1)$/i.test(
    basename(command),
  )
}

export function loginArgs(method: AuthMethodTerminal) {
  const args = method.args ?? []
  const env = method.env ?? {}
  check(
    args.every((a) => !/[\p{Cc}\p{Bidi_Control}]/u.test(a)),
    'error.loginArgs',
  )
  for (const [name, value] of Object.entries(env)) {
    check(
      /^[A-Za-z_]\w*$/.test(name) && !/[\p{Cc}\p{Bidi_Control}]/u.test(value),
      'error.loginEnv',
    )
    check(
      !/^(?:path$|pathext$|home$|shell$|ld_|dyld_|node_|python|ruby|perl|bash_|env$|zdotdir|npm_|dsh_|.*proxy$|ssl_|.*_ca_bundle$)/i.test(
        name,
      ),
      'error.protectedEnv',
      { name: String(name) },
    )
  }
  return { args, env }
}

// Signal readiness only. Neither the login ID nor PTY data goes on the
// shared stream; only the initiating reader can drain the private buffer.
export class TerminalLogin {
  readonly id = randomUUID()
  private abort = new AbortController()
  private pty?: Pty
  private output = ''
  private status: 'running' | 'failed' | 'success' = 'running'
  private timer?: NodeJS.Timeout
  constructor(
    readonly session: string,
    private expired: () => void,
    private readable: () => void,
  ) {}
  private expireAfter(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.close()
      this.expired()
    }, ms)
    this.timer.unref()
  }
  async start(
    provider: TerminalProvider,
    command: string,
    base: string[],
    cwd: string,
    configured: NodeJS.ProcessEnv,
    method: AuthMethodTerminal,
  ) {
    const { args, env } = loginArgs(method)
    // DSH overlays the parent environment. Explicit tombstones preserve the
    // same credential filtering as the ACP stdio launch.
    const removed = Object.fromEntries(
      Object.keys(process.env)
        .filter((k) => !Object.hasOwn(configured, k))
        .map((k) => [k, undefined]),
    )
    this.expireAfter(60000)
    const pty = await provider.spawnTerminal({
      argv: [command, ...base, ...args],
      cwd,
      env: { ...removed, ...configured, ...env },
      cols: 80,
      rows: 20,
      terminalType: 'xterm-256color',
      graceMs: 1000,
      signal: this.abort.signal,
    })
    if (this.abort.signal.aborted) {
      await pty.terminate()
      throw problem('error.loginCancelled')
    }
    this.pty = pty
    pty.output.setEncoding('utf8')
    pty.output.on('data', (s: string) => {
      if (this.abort.signal.aborted) return
      const wasEmpty = !this.output
      this.output = (this.output + s).slice(-262144)
      if (wasEmpty) this.readable()
    })
    pty.output.on('error', () => {
      this.status = 'failed'
      this.readable()
    })
    void pty.done
      .then(
        (result) => {
          if (this.status === 'running')
            this.status =
              result.exitCode === 0 && !result.signal ? 'success' : 'failed'
        },
        () => {
          this.status = 'failed'
        },
      )
      .then(() => {
        if (!this.abort.signal.aborted) this.readable()
      })
  }
  async exchange(input?: string, cols?: number) {
    check(this.pty && !this.abort.signal.aborted, 'error.loginEnded')
    // An interactive browser sign-in can be silent for several minutes.
    this.expireAfter(600000)
    if (this.status === 'running') {
      if (cols) await this.pty.resize(cols, 20)
      if (input) await this.pty.write(input)
    }
    const output = this.output
    this.output = ''
    return { output, status: this.status }
  }
  close() {
    if (this.abort.signal.aborted) return
    this.abort.abort()
    clearTimeout(this.timer)
    this.output = ''
    this.readable()
    if (this.pty && this.status !== 'success')
      void this.pty.terminate().catch(() => {})
  }
}
