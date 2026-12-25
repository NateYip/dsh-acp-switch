import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import example from '../examples/standalone/package.json' with { type: 'json' }

const cwd = mkdtempSync(join(tmpdir(), 'acp-core-consumer-'))
const pnpm = process.env.npm_execpath
const run = (...args) =>
  execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
try {
  execFileSync(
    process.execPath,
    [pnpm, 'pack', '--out', join(cwd, 'core.tgz')],
    {
      cwd: 'packages/core',
      stdio: 'inherit',
    },
  )
  const dependencies = {
    ...example.dependencies,
    '@acp-switch/core': 'file:./core.tgz',
  }
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ private: true, dependencies }),
  )
  for (const file of [
    'quickstart.mjs',
    'handoff.test.mjs',
    'agent.mjs',
    'replay-agent.mjs',
    'history-server.mjs',
  ]) {
    copyFileSync(join('examples/standalone', file), join(cwd, file))
  }
  run(
    pnpm,
    'install',
    '--ignore-scripts',
    '--no-frozen-lockfile',
    '--registry=https://registry.npmjs.org/',
  )
  run('quickstart.mjs')
  run('--test', 'handoff.test.mjs')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
