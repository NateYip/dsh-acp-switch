import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import pkg from '../../../../package.json' with { type: 'json' }
import type { Payload } from '../shared/contracts.js'
import { newer, stable, type UpdateState } from '../shared/updates.js'

const repo = 'NateYip/dsh-acp-switch'
const branch = 'master'
const day = 86400000
const installWindow = 600000
const sha40 = /^[0-9a-f]{40}$/
const repoOrigin =
  /^(?:git\+https:\/\/github\.com\/|https:\/\/github\.com\/|github:|git@github\.com:|git\+ssh:\/\/git@github\.com\/)NateYip\/dsh-acp-switch(?:\.git)?(?:#[^:]*)?$/i

const cache = z.object({
  auto: z.boolean(),
  source: z.enum(['local', 'registry', 'git', 'unknown']).optional(),
  checked: z.number().optional(),
  latest: z.string().regex(stable).optional(),
  commit: z.string().regex(sha40).optional(),
  error: z.boolean().optional(),
  installing: z
    .object({
      version: z.string().regex(stable),
      from: z.string(),
      started: z.number(),
    })
    .optional(),
})

const indexSchema = z.object({
  plugins: z.array(
    z.object({
      name: z.string(),
      versions: z.array(
        z.object({
          version: z.string(),
          source: z.object({
            type: z.string(),
            url: z.string().optional(),
            commit: z.string().optional(),
          }),
        }),
      ),
    }),
  ),
})

const manifestSchema = z.object({
  name: z.literal(pkg.name),
  version: z.string().regex(stable),
  dsh: z.object({ bundle: z.object({ patch: z.string() }) }),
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
    options: { spec?: string; approvedBuilds?: string[] },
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

export function parsePendingBuilds(content: string): string[] {
  const lines = content.split(/\r?\n/)
  const pending: string[] = []
  let inside = false
  for (const line of lines) {
    if (!inside) {
      if (/^allowBuilds:[ \t]*(?:#.*)?$/.test(line)) inside = true
      continue
    }
    if (/^[ \t]*(?:#.*)?$/.test(line)) continue
    if (!/^[ \t]+/.test(line)) break
    const match =
      /^[ \t]+(.+?):[ \t]+(['"]?)set this to true or false\2[ \t]*(?:#.*)?$/.exec(
        line,
      )
    if (!match) continue
    let key = match[1].trim()
    if (key.startsWith("'") && key.endsWith("'") && key.length >= 2)
      key = key.slice(1, -1).replace(/''/g, "'")
    else if (key.startsWith('"') && key.endsWith('"') && key.length >= 2) {
      try {
        const parsed: unknown = JSON.parse(key)
        if (typeof parsed === 'string') key = parsed
      } catch {
        continue
      }
    }
    if (key && !/[*?]/.test(key)) pending.push(key)
  }
  return pending
}

function findProfilePendingBuilds(): string[] {
  try {
    let dir = dirname(fileURLToPath(import.meta.url))
    for (let i = 0; i < 10; i++) {
      const workspace = join(dir, 'pnpm-workspace.yaml')
      const manifestPath = join(dir, 'package.json')
      if (existsSync(workspace) && existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          dsh?: { profile?: unknown }
          dependencies?: Record<string, unknown>
        }
        if (manifest.dsh?.profile || manifest.dependencies?.[pkg.name])
          return parsePendingBuilds(readFileSync(workspace, 'utf8'))
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    /* Profile workspace settings are optional or unreadable. */
  }
  return []
}

async function fetchManifest(ref: string, signal: AbortSignal) {
  const response = await fetch(
    `https://raw.githubusercontent.com/${repo}/${ref}/package.json`,
    { signal, redirect: 'error' },
  )
  if (!response.ok) throw Error('GitHub')
  return manifestSchema.parse(await response.json())
}

async function fromIndex(signal: AbortSignal) {
  const response = await fetch(
    `https://raw.githubusercontent.com/${repo}/${branch}/docs/index.json`,
    { signal, redirect: 'error' },
  )
  if (!response.ok) return undefined
  const index = indexSchema.parse(await response.json())
  const entry = index.plugins.find((p) => p.name === pkg.name)
  if (!entry) return undefined
  let best: { version: string; commit: string } | undefined
  for (const item of entry.versions) {
    if (
      stable.test(item.version) &&
      item.source.type === 'git' &&
      item.source.commit &&
      sha40.test(item.source.commit) &&
      repoOrigin.test(item.source.url ?? '') &&
      (!best || newer(item.version, best.version))
    )
      best = { version: item.version, commit: item.source.commit }
  }
  if (!best) return undefined
  const manifest = await fetchManifest(best.commit, signal)
  if (manifest.version !== best.version) return undefined
  return { latest: manifest.version, commit: best.commit }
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
    .regex(sha40)
    .parse((await head.text()).trim())
}

async function github(signal: AbortSignal, pin: boolean) {
  // Prefer the static plugin index to avoid unauthenticated GitHub API rate limits
  // and stay aligned with exact release commits.
  const indexed = await fromIndex(signal).catch(() => undefined)
  if (indexed)
    return { latest: indexed.latest, commit: pin ? indexed.commit : undefined }
  // Rate-limited clients can still compare versions, but never install an unpinned ref.
  const commit = pin ? await revision(signal).catch(() => undefined) : undefined
  const manifest = await fetchManifest(commit ?? branch, signal)
  return { latest: manifest.version, commit }
}

export class Updates {
  private file: string
  private data: z.infer<typeof cache> = { auto: false }
  private token?: string
  private pendingBuilds?: string[]
  private inFlight = false
  private disposed = false
  private queue = Promise.resolve()
  constructor(
    dir: string,
    private manager: () => UpdateManager | undefined,
    private busy: () => boolean,
    private readPendingBuilds: () => string[] = findProfilePendingBuilds,
  ) {
    this.file = join(dir, 'updates.json')
    try {
      this.data = cache.parse(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch {
      /* No consent or cached result by default. */
    }
  }
  dispose() {
    this.disposed = true
  }
  private save(data: typeof this.data) {
    if (this.disposed) return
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
    const busy = this.busy()
    const { action } = request
    let finished: z.infer<typeof cache>['installing']
    if (this.data.installing && !this.inFlight) {
      const age = Date.now() - this.data.installing.started
      if (age >= 0 && age < installWindow) finished = this.data.installing
      this.save({ ...this.data, installing: undefined })
    }
    if (action === 'enable' || action === 'disable')
      this.save({ ...this.data, auto: action === 'enable' })
    const age = Date.now() - (this.data.checked ?? 0)
    const due = this.data.source !== source || age >= day || age < 0
    if (action === 'check' || (action !== 'install' && this.data.auto && due)) {
      this.token = undefined
      this.pendingBuilds = undefined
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
    const state: UpdateState = { current, source, auto, busy }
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
        (source === 'git' && commit && repoOrigin.test(bundle.source ?? '')))
    if (!canInstall) {
      this.token = undefined
      this.pendingBuilds = undefined
    } else if (action !== 'install') {
      const diskPending = this.readPendingBuilds()
      if (diskPending.length) this.pendingBuilds = diskPending
    }
    if (finished && action === 'status') {
      if (!newer(finished.version, current)) {
        this.pendingBuilds = undefined
        this.token = undefined
        return { ...state, outcome: 'applied' }
      }
      if (canInstall && this.pendingBuilds?.length) {
        state.token = this.token ??= randomUUID()
        state.pendingBuilds = this.pendingBuilds
        return { ...state, outcome: 'pending' }
      }
      this.pendingBuilds = undefined
      if (canInstall) state.token = this.token ??= randomUUID()
      return { ...state, outcome: 'failed' }
    }
    if (action !== 'install') {
      if (canInstall) {
        state.token = this.token ??= randomUUID()
        if (this.pendingBuilds?.length)
          state.pendingBuilds = this.pendingBuilds
      }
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
    if (busy)
      return {
        ...state,
        token: this.token,
        ...(this.pendingBuilds?.length
          ? { pendingBuilds: this.pendingBuilds }
          : {}),
        outcome: 'busy',
      }
    let approvedBuilds: string[] | undefined
    if (request.approveBuilds) {
      const diskPending = this.readPendingBuilds()
      const approved = diskPending.length ? diskPending : this.pendingBuilds
      if (!approved?.length) {
        this.token = undefined
        this.pendingBuilds = undefined
        return { ...state, outcome: 'failed' }
      }
      approvedBuilds = [...approved]
    }
    this.token = undefined
    this.inFlight = true
    this.save({
      ...this.data,
      installing: { version: latest, from: current, started: Date.now() },
    })
    try {
      const change = await manager.updateBundle(pkg.name, latest, {
        ...(source === 'git'
          ? { spec: `git+https://github.com/${repo}.git#${commit}` }
          : {}),
        ...(approvedBuilds ? { approvedBuilds } : {}),
      })
      if (!this.disposed) this.save({ ...this.data, installing: undefined })
      if (change.result.pendingBuilds?.length) {
        this.pendingBuilds = [...change.result.pendingBuilds]
        const token = (this.token = randomUUID())
        return {
          ...state,
          token,
          pendingBuilds: this.pendingBuilds,
          outcome: 'pending',
        }
      }
      if (change.step === 'install') {
        if (change.result.application === 'applied') {
          this.pendingBuilds = undefined
          return { ...state, current: latest, outcome: 'applied' }
        }
        if (change.result.application === 'restart-required') {
          this.pendingBuilds = undefined
          return { ...state, outcome: 'restart' }
        }
      }
    } catch {
      /* The plugin may be unloaded during a native update. */
      if (!this.disposed) this.save({ ...this.data, installing: undefined })
    } finally {
      this.inFlight = false
    }
    this.pendingBuilds = undefined
    return { ...state, outcome: 'failed' }
  }
}
