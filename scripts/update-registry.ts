// Developer-only snapshot. Inspect the diff before releasing. Never run a registry command here.
import { readFile, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { z } from 'zod'
const source =
  'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const iconBase = 'https://cdn.agentclientprotocol.com/registry/v1/latest/'
const binary = z.object({
  cmd: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
})
const runner = binary.omit({ cmd: true }).extend({ package: z.string() })
const schema = z.object({
  version: z.string(),
  agents: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      icon: z.string().nullish(),
      website: z.string().nullish(),
      repository: z.string().nullish(),
      distribution: z.object({
        binary: z.record(z.string(), binary).nullish(),
        npx: runner.nullish(),
        uvx: runner.nullish(),
      }),
    }),
  ),
})
const registry = schema.parse(
  process.argv[2]
    ? JSON.parse(await readFile(process.argv[2], 'utf8'))
    : await fetch(source, { signal: AbortSignal.timeout(15000) }).then((r) =>
        r.json(),
      ),
)
const aliases: Record<string, string[]> = {
  'codebuddy-code': ['codebuddy'],
  'claude-acp': ['claude-agent-acp', 'claude-code-acp'],
  gemini: ['gemini'],
  'github-copilot-cli': ['copilot'],
  'gitlab-duo': ['duo'],
  'grok-build': ['grok'],
  'kimi-code': ['kimi-code', 'kimi'],
  'qwen-code': ['qwen'],
  poolside: ['pool'],
  'minimax-code': ['minimax-code'],
  dirac: ['dirac', 'dirac-cli'],
  kilo: ['kilo'],
  qoder: ['qodercli'],
  'factory-droid': ['droid'],
}
if (!registry.version.startsWith('1.') || !registry.agents.length)
  throw Error('Unsupported registry')
const agents = registry.agents
  .filter((a) => !['opencode-v2'].includes(a.id))
  .map((a) => {
    const d = a.distribution,
      runner = d.npx ? 'npx' : d.uvx ? 'uvx' : null
    const dist = runner
      ? d[runner]
      : (d.binary?.['darwin-aarch64'] ?? Object.values(d.binary ?? {})[0])
    if (!dist) throw Error('Missing distribution: ' + a.id)
    const bin = aliases[a.id] || [
      'cmd' in dist
        ? basename(dist.cmd)
        : dist.package.split('/').pop()!.split(/@|==/)[0],
    ]
    let pkg = 'package' in dist ? dist.package : ''
    if (runner === 'uvx') pkg = pkg.replace('@', '==')
    const url = a.website || a.repository || ''
    if (
      !bin.every((v) => /^[\w.-]+$/.test(v) && !v.startsWith('.')) ||
      !url.startsWith('https://') ||
      (a.icon && a.icon !== iconBase + a.id + '.svg') ||
      (runner && !/^(@[\w-]+\/)?[\w.-]+(@|==)\d[\w.+-]*$/.test(pkg))
    )
      throw Error('Review ' + a.id)
    return {
      id: a.id,
      name: a.name,
      url,
      icon: a.icon || undefined,
      bin,
      args: dist.args || [],
      env: dist.env,
      ...(runner ? { runner, pkg } : {}),
    }
  })
await writeFile(
  new URL('../packages/plugin-dsh/src/registry.json', import.meta.url),
  JSON.stringify({ source, version: registry.version, agents }, null, 2) + '\n',
)
