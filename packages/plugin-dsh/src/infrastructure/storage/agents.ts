import { check, codeOf, problem } from '../../shared/check.js'
import { config, key, savedAgent, type Agent } from '../../shared/schemas.js'
import { z } from 'zod'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
const sensitive =
  /token|password|passwd|secret|api[-_]?key|authorization|cookie|credential|private[-_]?key/i
function validate(a: z.output<typeof config>) {
  check(!Object.keys(a.env).some((k) => sensitive.test(k)), 'error.sensitive')
  for (const s of a.mcpServers) {
    // Validate on save, not while decoding the store: legacy entries must
    // remain editable without invalidating every other agent.
    if ('command' in s)
      check(isAbsolute(s.command), 'error.mcpPath', { name: s.name })
    check(
      !('env' in s ? s.env : s.headers).some((p) => sensitive.test(p.name)),
      'error.mcpSecret',
    )
    if ('url' in s) {
      const u = new URL(s.url)
      check(
        !u.password &&
          !u.username &&
          ![...u.searchParams.keys()].some((k) => sensitive.test(k)),
        'error.mcpUrl',
      )
    }
  }
  check(
    ![a, ...a.mcpServers].some(
      (s) =>
        'args' in s &&
        s.args.some((v) =>
          /^--?[^=]*(token|pass(word)?|secret|api[-_]?key|authorization)/i.test(
            v,
          ),
        ),
    ),
    'error.argumentSecret',
  )
}

interface Credential {
  setPassword(value: string): unknown
  getPassword(): string | null | Promise<string | null>
  deleteCredential(): unknown
}
export class AgentStore {
  agents: Agent[]
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })

    try {
      this.agents = z
        .array(savedAgent)
        .parse(JSON.parse(readFileSync(join(dir, 'agents.json'), 'utf8')))
    } catch (e) {
      if (codeOf(e) !== 'ENOENT') throw e
      this.agents = []
    }
  }
  saveAgents(agents: Agent[]) {
    const file = join(this.dir, 'agents.json')
    writeFileSync(file + '.tmp', JSON.stringify(agents, null, 2), {
      mode: 0o600,
    })
    renameSync(file + '.tmp', file)
    this.agents = agents
  }
  add(input: unknown, existingId?: string) {
    const parsed = config.safeParse(input)
    check(parsed.success, 'error.agentConfig')
    validate(parsed.data)
    const existing = existingId ? this.agent(existingId) : null
    const a = {
      ...parsed.data,
      id: existing?.id || randomUUID(),
      secrets: existing?.secrets || [],
    }
    this.saveAgents(
      existing
        ? this.agents.map((x) => (x === existing ? a : x))
        : [...this.agents, a],
    )
    return a
  }
  agent(id?: string | null) {
    const a = this.agents.find((a) => a.id === id)
    check(a, 'error.addAgent')
    return a
  }
  async entry(a: Agent, name: string): Promise<Credential> {
    // Optional native module: plain agents must work even on platforms
    // without a prebuilt keychain binding.
    const moduleName = '@napi-rs/keyring'
    const {
      AsyncEntry,
    }: {
      AsyncEntry: new (service: string, account: string) => Credential
    } = await import(moduleName)
    return new AsyncEntry('dsh-acp-switch', a.id + ':' + name)
  }
  private async withCredential<T>(
    a: Agent,
    name: string,
    use: (entry: Credential) => T | Promise<T>,
  ): Promise<T> {
    check(key.safeParse(name).success, 'error.envName')
    try {
      return await use(await this.entry(a, name))
    } catch {
      // Do not expose native errors or fall back to an untrusted env value.
      throw problem('error.keychainUnavailable')
    }
  }
  async setSecret(a: Agent, name: string, value?: string) {
    await this.withCredential(a, name, (entry) =>
      value ? entry.setPassword(value) : entry.deleteCredential(),
    )
    a.secrets = a.secrets.filter((n) => n !== name)
    if (value) a.secrets.push(name)
    this.saveAgents(this.agents)
  }
  async environment(a: Agent) {
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) => !sensitive.test(k) && !/^EKO_GATEWAY_|^DSH_/.test(k),
      ),
    )
    Object.assign(env, a.env)
    for (const n of a.secrets) {
      const value = await this.withCredential(a, n, (entry) =>
        entry.getPassword(),
      )
      check(value, 'error.keychainVariable', { name: String(n) })
      env[n] = value
    }
    return env
  }
}
