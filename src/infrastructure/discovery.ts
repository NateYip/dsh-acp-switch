import { search } from '../shared/command.js'
import { access, readdir, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { join, basename, isAbsolute, delimiter } from 'node:path'
import { randomUUID } from 'node:crypto'
import registry from '../registry.json' with { type: 'json' }
import { check } from '../shared/check.js'

import type { Storage } from './storage/index.js'
import type { Agent } from '../shared/schemas.js'
import type { Preset, Proposal } from '../shared/events.js'
import type { Payload } from '../shared/contracts.js'
const adapters: Record<string, string> = {
  'codex-acp': 'codex',
  'claude-acp': 'claude',
  'pi-acp': 'pi',
}
const popular = [
  'codebuddy-code',
  'claude-acp',
  'codex-acp',
  'gemini',
  'opencode',
  'cursor',
  'github-copilot-cli',
]
const order = (id: string) =>
  popular.includes(id) ? popular.indexOf(id) : popular.length
const names = new Set([
  ...registry.agents.flatMap((a) => a.bin),
  ...Object.values(adapters),
  'npx',
  'uvx',
])
// npm ships a POSIX script alongside npx.cmd on Windows. Only use the
// Windows entry point there; other .cmd shims cannot be spawned directly.
export function executableName(file: string, platform = process.platform) {
  if (platform !== 'win32') return file
  const lower = file.toLowerCase()
  if (lower === 'npx.cmd') return 'npx'
  if (lower === 'npx.exe' || !lower.endsWith('.exe')) return ''
  return lower.slice(0, -4)
}
export async function searchPaths(
  home = homedir(),
  path = process.env.PATH || '',
) {
  const nvm = join(home, '.nvm/versions/node')
  const versions = (await readdir(nvm).catch(() => []))
    .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .slice(0, 10)
  return [
    ...new Set(
      [
        ...path.split(delimiter),
        ...[
          '.local/bin',
          '.volta/bin',
          '.bun/bin',
          '.npm-global/bin',
          '.opencode/bin',
          '.codebuddy/bin',
          '.cargo/bin',
          'Library/pnpm',
        ].map((d) => join(home, d)),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        ...versions.map((v) => join(nvm, v, 'bin')),
        '/usr/bin',
        '/bin',
      ].filter(
        (dir) =>
          isAbsolute(dir) &&
          !/(?:^|[\\/])node_modules[\\/]\.bin[\\/]*$/i.test(dir),
      ),
    ),
  ]
}

// Inspect only known executable names. Never run shell startup files or a candidate.
export async function discover(
  saved: Agent[] = [],
  dirs?: string[],
): Promise<Preset[]> {
  dirs ??= await searchPaths()
  const bins = new Map<string, string>()
  const available = await Promise.all(
    dirs.map(async (dir) => {
      const files = await readdir(dir).catch(() => [])
      return Promise.all(
        files
          .filter((f) => names.has(executableName(f)))
          .map(async (name) => {
            const file = join(dir, name)
            try {
              await access(file, constants.X_OK)
              if ((await stat(file)).isFile())
                return [executableName(name), file] as const
            } catch {}
          }),
      )
    }),
  )
  for (const e of available.flat()) if (e && !bins.has(e[0])) bins.set(...e)
  const seen = new Set<string>()
  return [...registry.agents]
    .sort((a, b) => order(a.id) - order(b.id) || a.name.localeCompare(b.name))
    .map((a) => {
      const local = a.bin.map((n) => bins.get(n)).find(Boolean)
      const base = adapters[a.id]
      const runner = a.runner ? bins.get(a.runner) : undefined
      const command = local || runner
      const args =
        local || !a.runner
          ? a.args
          : [...(a.runner === 'npx' ? ['--yes'] : []), a.pkg!, ...a.args]
      const savedAgent = saved.find((s) => {
        const name = executableName(basename(s.command)) || basename(s.command)
        return (
          s.registryId === a.id ||
          ((a.bin.includes(name) ||
            (a.runner && name === a.runner && s.args.includes(a.pkg))) &&
            JSON.stringify(s.args) ===
              JSON.stringify(a.bin.includes(name) ? a.args : args))
        )
      })
      const key = local && JSON.stringify([local, args])
      const duplicate = key && seen.has(key)
      if (key) seen.add(key)
      return {
        ...a,
        env: a.env
          ? (Object.fromEntries(Object.entries(a.env)) as Record<
              string,
              string
            >)
          : undefined,
        local: !!local,
        base: !local && bins.has(base) ? base : undefined,
        command,
        args,
        installed: savedAgent?.id,
        duplicate,
      }
    })
    .filter((a) => !a.duplicate)
    .sort(
      (a, b) =>
        Number(b.local) - Number(a.local) ||
        Number(!!b.base) - Number(!!a.base),
    )
}

export async function addPreset(
  db: Storage,
  { registryId, command, args }: Payload<'addPreset'>,
  dirs?: string[],
) {
  const item = (await discover(db.agents, dirs)).find(
    (a) => a.id === registryId,
  )
  check(item, 'error.selectAgent')
  check(
    item.command &&
      item.command === command &&
      JSON.stringify(args) === JSON.stringify(item.args),
    'error.launchChanged',
  )
  const existing = db.agents.find(
    (a) => a.id === item.installed || a.registryId === registryId,
  )
  if (existing) {
    check(
      existing.command === item.command &&
        JSON.stringify(existing.args) === JSON.stringify(item.args),
      'error.existingAgent',
    )
    return existing
  }
  return db.add({
    registryId,
    name: item.name,
    command: item.command,
    args: item.args,
    env: item.env,
  })
}

// Host tool accepts names only. Only the owner RPC can actually save or launch a preset.
export class Suggestions {
  pending = new Map<string, Proposal>()
  constructor(
    private db: Pick<Storage, 'agents'> & Partial<Pick<Storage, 'changed'>>,
  ) {}
  get(session: string) {
    const item = this.pending.get(session)
    if (item && item.expires > Date.now()) return item
    this.pending.delete(session)
    return null
  }
  dismiss(session: string, id: string) {
    if (this.get(session)?.id === id) this.pending.delete(session)
  }
  tool() {
    return {
      name: 'acp_agents',
      description:
        'Find ACP-compatible agents in the bundled Agent Client Protocol registry and local CLI candidates. When the user wants to add, install or switch an ACP agent, use propose with its name, e.g. Codex or CodeBuddy. A review card appears above the DSH input for the owner. Never run commands, ask for credentials or claim an installation succeeded. For unknown names offer manual setup.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['search', 'propose'] },
          query: {
            type: 'string',
            description: 'Agent name or registry id. Empty lists all.',
          },
        },
        required: ['action', 'query'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'string' },
        render: (_: unknown, text: string) => [{ type: 'text', text }],
      },
      execute: async (
        { action, query }: { action: string; query: string },
        exec: {
          agent?: { id: string; session: { header: { origin?: string } } }
          signal: AbortSignal
        },
      ) => {
        const session = exec.agent?.id
        check(
          session && exec.agent?.session.header.origin !== 'subagent',
          'error.mainSession',
        )
        check(
          typeof query === 'string' &&
            query.length <= 96 &&
            ['search', 'propose'].includes(action),
          'error.agentName',
        )
        exec.signal.throwIfAborted()
        const items = search(await discover(this.db.agents), query)
        exec.signal.throwIfAborted()
        const review = action === 'propose'
        if (review) {
          const match =
            items.find((a) => a.id === query) ||
            (items.length === 1 ? items[0] : null)
          this.pending.set(session, {
            id: randomUUID(),
            query,
            registryId: match?.id,
            name: match?.name,
            expires: Date.now() + 600000,
          })
          this.db.changed?.(session)
        }
        return JSON.stringify({
          review,
          agents: items.map((a) => ({
            id: a.id,
            name: a.name,
            configured: !!a.installed,
            localCandidate: a.local,
            requires: a.command
              ? a.local
                ? undefined
                : a.runner
              : a.runner || 'manual install',
          })),
        })
      },
    }
  }
}
