import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import semver from 'semver'
import manifest from '../package.json' with { type: 'json' }

const range = manifest.engines.dsh
const response = await fetch('https://registry.npmjs.org/@deepseek-ai%2fdsh', {
  headers: { accept: 'application/vnd.npm.install-v1+json' },
  signal: AbortSignal.timeout(30000),
})
if (!response.ok) throw new Error(`DSH registry: HTTP ${response.status}`)
const { versions } = await response.json()
const stable = Object.keys(versions).filter(
  (v) => semver.valid(v) && !semver.prerelease(v) && semver.satisfies(v, range),
)
const version = semver.maxSatisfying(stable, range)
if (!version) {
  const message = `Skipped DSH smoke: no stable @deepseek-ai/dsh satisfies ${range}`
  console.log(message)
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n')
} else {
  const home = mkdtempSync(join(tmpdir(), 'acp-dsh-'))
  const plugin = (...args) =>
    execFileSync(
      process.execPath,
      [
        process.env.npm_execpath,
        'dlx',
        `@deepseek-ai/dsh@${version}`,
        'plugin',
        '--profile',
        'web',
        ...args,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          DSH_HOME: home,
          npm_config_ignore_workspace_root_check: 'true',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    )
  try {
    console.log(`Testing DSH ${version}`)
    console.log(plugin('add', './'))
    assert.ok(
      plugin('list').includes(manifest.name),
      'Plugin missing from DSH web profile',
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
