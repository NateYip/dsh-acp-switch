import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import pkg from '../../package.json' with { type: 'json' }
import type { Payload } from '../shared/contracts.js'
import { newer, stable, type UpdateState } from '../shared/updates.js'

const repo = 'NateYip/dsh-acp-switch'
const branch = 'master'
const day = 86400000
const cache = z.object({
  auto: z.boolean(),
  source: z.enum(['local', 'registry', 'git', 'unknown']).optional(),
  checked: z.number().optional(),
  latest: z.string().regex(stable).optional(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  error: z.boolean().optional(),
})

type Bundle = {
  source?: string
  update?: 'git' | 'registry'
  version?: string
  name: string
}
export interface UpdateManager {
  listBundles(options: { names: string[] }): Promise<Bundle[]> | Bundle[]
  listVersions(
    name: string,
    options: object,
    signal: AbortSignal,
  ): Promise<{
    status: string
    versions?: {
      version: string
      bundle: boolean
      incompatible?: unknown
      deprecated?: string
      prerelease: boolean
    }[]
  }>
  updateBundle(
    name: string,
    version: string,
    options: { spec?: string },
  ): Promise<{
    step: string
    result: { application: string; pendingBuilds?: string[] }
  }>
}

function origin(bundle?: Bundle): UpdateState['source'] {
  if (/^(link:|file:|\/|[A-Za-z]:[\\/])/.test(bundle?.source ?? ''))
    return 'local'
  return bundle?.update ?? 'unknown'
}

async function revision(signal: AbortSignal) {
  // Check a single immutable revision, including when master moves between requests.
  const head = await fetch(
    `https://api.github.com/repos/${repo}/commits/${branch}`,
    {
      headers: {
        Accept: 'application/vnd.github.sha',
        'User-Agent': `${pkg.name}/${pkg.version}`,
      },
      signal,
      redirect: 'error',
    },
  )
  if (!head.ok) throw Error('GitHub')
  return z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .parse((await head.text()).trim())
}

async function github(signal: AbortSignal, pin: boolean) {
  // Rate-limited clients can still compare versions, but never install an unpinned ref.
  const commit = pin ? await revision(signal).catch(() => undefined) : undefined
  const response = await fetch(
    `https://raw.githubusercontent.com/${repo}/${commit ?? branch}/package.json`,
    { signal, redirect: 'error' },
  )
  if (!response.ok) throw Error('GitHub')
  const manifest = z
    .object({
      name: z.literal(pkg.name),
      version: z.string().regex(stable),
      dsh: z.object({ bundle: z.object({ patch: z.string() }) }),
    })
    .parse(await response.json())
  return { latest: manifest.version, commit }
}

export class Updates {
  private file: string
  private data: z.infer<typeof cache> = { auto: false }
  private token?: string
  private queue = Promise.resolve()
  constructor(
    dir: string,
    private manager: () => UpdateManager | undefined,
    private busy: () => boolean,
  ) {
    this.file = join(dir, 'updates.json')
    try {
      this.data = cache.parse(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch {
      /* No consent or cached result by default. */
    }
  }
  private save(data: typeof this.data) {
    const tmp = `${this.file}.${randomUUID()}`
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, this.file)
    this.data = data
  }
  run(request: Payload<'updates'>) {
    const next = this.queue.then(() => this.execute(request))
    this.queue = next.then(
      () => {},
      () => {},
    )
    return next
  }
  private async execute(request: Payload<'updates'>): Promise<UpdateState> {
    const manager = this.manager()
    const bundle = (await manager?.listBundles({ names: [pkg.name] }))?.find(
      (b) => b.name === pkg.name,
    )
    const source = origin(bundle)
    const current = bundle?.version ?? pkg.version
    const { action } = request
    if (action === 'enable' || action === 'disable')
      this.save({ ...this.data, auto: action === 'enable' })
    const age = Date.now() - (this.data.checked ?? 0)
    const due = this.data.source !== source || age >= day || age < 0
    if (action === 'check' || (action !== 'install' && this.data.auto && due)) {
      this.token = undefined
      const checked = Date.now()
      const auto = this.data.auto
      const signal = AbortSignal.timeout(12000)
      let result: typeof this.data
      try {
        if (manager && source === 'registry') {
          const list = await manager.listVersions(pkg.name, {}, signal)
          if (list.status !== 'listed' || !list.versions)
            throw Error('registry')
          let latest = current
          for (const v of list.versions)
            if (
              v.bundle &&
              !v.prerelease &&
              !v.deprecated &&
              !v.incompatible &&
              newer(v.version, latest)
            )
              latest = v.version
          result = { auto, checked, source, latest }
        } else
          result = {
            auto,
            checked,
            source,
            ...(await github(signal, source === 'git')),
          }
      } catch {
        result = { auto, checked, source, error: true }
      }
      this.save(result)
    }
    const { auto, latest, checked, commit, error } = this.data
    const state: UpdateState = { current, source, auto }
    if (this.data.source === source)
      Object.assign(state, { latest, checked, error })
    // Only DSH can replace a package. Never accept a client-supplied spec or version.
    const canInstall =
      manager &&
      checked &&
      Date.now() - checked < day &&
      bundle?.version === current &&
      this.data.source === source &&
      latest &&
      newer(latest, current) &&
      (source === 'registry' ||
        (source === 'git' &&
          commit &&
          /^(?:git\+https:\/\/github\.com\/|https:\/\/github\.com\/|github:|git@github\.com:|git\+ssh:\/\/git@github\.com\/)NateYip\/dsh-acp-switch(?:\.git)?(?:#[^:]*)?$/i.test(
            bundle.source ?? '',
          )))
    if (!canInstall) this.token = undefined
    if (action !== 'install') {
      if (canInstall) state.token = this.token ??= randomUUID()
      return state
    }
    if (
      !canInstall ||
      !manager ||
      !latest ||
      request.token !== this.token ||
      due
    )
      return { ...state, outcome: 'failed' }
    if (this.busy()) return { ...state, token: this.token, outcome: 'busy' }
    this.token = undefined
    try {
      const change = await manager.updateBundle(
        pkg.name,
        latest,
        source === 'git'
          ? { spec: `git+https://github.com/${repo}.git#${commit}` }
          : {},
      )
      if (change.result.pendingBuilds?.length)
        return { ...state, outcome: 'pending' }
      if (change.step === 'install') {
        if (change.result.application === 'applied')
          return { ...state, current: latest, outcome: 'applied' }
        if (change.result.application === 'restart-required')
          return { ...state, outcome: 'restart' }
      }
    } catch {
      /* The plugin may be unloaded during a native update. */
    }
    return { ...state, outcome: 'failed' }
  }
}
