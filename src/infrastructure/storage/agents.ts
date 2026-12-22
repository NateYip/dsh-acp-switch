import { check, codeOf } from '../../shared/check.js'
import { config, key, savedAgent, type Agent } from '../../shared/schemas.js'
import { z } from 'zod'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const sensitive =
  /token|password|passwd|secret|api[-_]?key|authorization|cookie|credential|private[-_]?key/i
function validate(a: z.output<typeof config>) {
  check(
    !Object.keys(a.env).some((k) => sensitive.test(k)),
    '敏感变量请使用钥匙串',
  )
  for (const s of a.mcpServers) {
    check(
      !('env' in s ? s.env : s.headers).some((p) => sensitive.test(p.name)),
      'MCP 配置不可存放凭据',
    )
    if ('url' in s) {
      const u = new URL(s.url)
      check(
        !u.password &&
          !u.username &&
          ![...u.searchParams.keys()].some((k) => sensitive.test(k)),
        'MCP 地址不可含凭据',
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
    '启动参数不可含凭据',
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
    check(parsed.success, '请检查 Agent 名称、命令、MCP 或绝对目录配置')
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
    check(a, '请先添加 Agent')
    return a
  }
  async entry(a: Agent, name: string): Promise<Credential> {
    check(key.safeParse(name).success, '环境变量名无效')
    const { AsyncEntry } = await import('@napi-rs/keyring')
    return new AsyncEntry('dsh-acp-switch', a.id + ':' + name)
  }
  async setSecret(a: Agent, name: string, value?: string) {
    const entry = await this.entry(a, name)
    if (value) await entry.setPassword(value)
    else await entry.deleteCredential()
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
      const value = await (await this.entry(a, n)).getPassword()
      check(value, '请重新保存钥匙串变量 ' + n)
      env[n] = value
    }
    return env
  }
}
