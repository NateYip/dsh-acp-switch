import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

test('Gitflow preview, preparation and finish only write to the intended refs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'acp-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'checkout')
  mkdirSync(cwd)
  const env = {
    ...process.env,
    PATH: `${root}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  const git = (...args) => run('git', ...args)
  const release = (...args) =>
    run(process.execPath, resolve('scripts/release.mjs'), ...args)
  const commit = (message) => git('commit', '--allow-empty', '-m', message)
  // Never contact GitHub or use the developer's remotes/credentials.
  writeFileSync(
    join(root, 'gh'),
    `#!/bin/sh
case "$1 $2" in
  "pr list") echo "$PENDING" ;;
  "pr create"|"release create") echo "$*" ;;
  "release list") echo '[]' ;;
  "api "*) echo "$MERGED" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  )
  git('init', '-b', 'master')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.com')
  git('init', '--bare', join(root, 'origin.git'))
  git('remote', 'add', 'origin', join(root, 'origin.git'))
  mkdirSync(join(cwd, 'docs'))
  copyFileSync('.release-it.json', join(cwd, '.release-it.json'))
  writeFileSync(join(cwd, '.gitignore'), 'node_modules\n')
  symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'dir')
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({
      name: 'example',
      version: '1.0.0',
      engines: { dsh: '^0.3.0' },
    }),
  )
  writeFileSync(
    join(cwd, 'docs/index.json'),
    JSON.stringify({
      plugins: [
        {
          name: 'example',
          repository: { url: 'https://example.org/plugin' },
          versions: [],
        },
      ],
    }),
  )
  git(
    'add',
    '.release-it.json',
    'package.json',
    'docs/index.json',
    '.gitignore',
  )
  commit('chore: initial')
  git('tag', 'v1.0.0')
  git('push', 'origin', 'master', '--tags')
  git('switch', '-c', 'develop')
  commit('docs: update manual')
  assert.match(release('preview'), /No new version/)
  commit('fix: fix something')
  assert.match(release('preview'), /1\.0\.1/)
  commit('feat: new adapter')
  assert.match(release('preview'), /1\.1\.0/)
  assert.equal(git('status', '--porcelain'), '')
  git('push', '-u', 'origin', 'develop')
  env.PENDING = 'pending-release'
  assert.match(release('prepare'), /pending-release/)
  assert.equal(git('branch', '--list', 'release/*'), '')
  env.PENDING = ''
  assert.match(
    release('prepare'),
    /pr create --base master --head release\/1\.1\.0/,
  )
  assert.equal(git('branch', '--show-current'), 'develop')
  assert.match(git('show', 'release/1.1.0:CHANGELOG.md'), /new adapter/)
  assert.equal(git('tag'), 'v1.0.0')
  assert.throws(
    () => release('prepare'),
    /Release branch or tag already exists/,
  )
  commit('feat!: change public API')
  assert.match(release('preview'), /2\.0\.0/)
  git('switch', 'master')
  git('merge', '--no-ff', 'release/1.1.0', '-m', 'Merge release')
  git('push', 'origin', 'master')
  release('verify', 'release/1.1.0')
  assert.throws(() => release('verify', 'release/1.2.0'))
  env.MERGED = '[]'
  assert.throws(() => release('finish'), /Expected a merged release/)
  const repo = { full_name: 'example/plugin' }
  env.MERGED = JSON.stringify([
    {
      merged_at: 'now',
      merge_commit_sha: git('rev-parse', 'HEAD'),
      base: { ref: 'master', repo },
      head: { ref: 'release/1.1.0', repo },
      html_url: 'example',
    },
  ])
  const output = release('finish')
  assert.match(output, /release create v1\.1\.0/)
  assert.ok(
    output.includes(
      'dsh plugin --profile web add https://example.org/plugin/releases/download/v1.1.0/example-1.1.0.tgz',
    ),
  )
  assert.match(output, /pr create --base develop --head master/)
  assert.equal(git('rev-parse', 'v1.1.0^{commit}'), git('rev-parse', 'master'))
})

test('Gitflow prepare automatically bumps acp-handoff only when packages/core has releasable changes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'acp-release-core-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'checkout')
  mkdirSync(cwd)
  const env = {
    ...process.env,
    PATH: `${root}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  const git = (...args) => run('git', ...args)
  const release = (...args) =>
    run(process.execPath, resolve('scripts/release.mjs'), ...args)
  writeFileSync(
    join(root, 'gh'),
    `#!/bin/sh
case "$1 $2" in
  "pr list") echo "" ;;
  "pr create"|"release create") echo "$*" ;;
  "release list") echo '[]' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  )

  git('init', '-b', 'master')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.com')
  git('init', '--bare', join(root, 'origin.git'))
  git('remote', 'add', 'origin', join(root, 'origin.git'))
  mkdirSync(join(cwd, 'docs'))
  mkdirSync(join(cwd, 'packages/core/src'), { recursive: true })
  mkdirSync(join(cwd, 'packages/core/tests'), { recursive: true })
  mkdirSync(join(cwd, 'packages/plugin-dsh/src'), { recursive: true })
  copyFileSync('.release-it.json', join(cwd, '.release-it.json'))
  writeFileSync(join(cwd, '.gitignore'), 'node_modules\n')
  symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'dir')
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({
      name: 'example',
      version: '1.0.0',
      engines: { dsh: '^0.3.0' },
    }),
  )
  writeFileSync(
    join(cwd, 'packages/core/package.json'),
    JSON.stringify({ name: 'acp-handoff', version: '0.1.0' }, null, 2) + '\n',
  )
  writeFileSync(join(cwd, 'packages/core/src/index.ts'), 'export const v = 1\n')
  writeFileSync(join(cwd, 'packages/core/tests/a.test.mjs'), '// test\n')
  writeFileSync(
    join(cwd, 'packages/plugin-dsh/src/index.ts'),
    'export const p = 1\n',
  )
  writeFileSync(
    join(cwd, 'docs/index.json'),
    JSON.stringify({
      plugins: [
        {
          name: 'example',
          repository: { url: 'https://example.org/plugin' },
          versions: [],
        },
      ],
    }),
  )
  git('add', '.')
  git('commit', '-m', 'chore: initial')
  git('tag', 'v1.0.0')
  git('push', 'origin', 'master', '--tags')
  git('switch', '-c', 'develop')

  // 1. Plugin-only feat + core test-only + core docs-only -> core stays 0.1.0
  writeFileSync(
    join(cwd, 'packages/plugin-dsh/src/index.ts'),
    'export const p = 2\n',
  )
  writeFileSync(join(cwd, 'packages/core/tests/a.test.mjs'), '// test 2\n')
  git('add', '.')
  git('commit', '-m', 'feat(plugin): add ui feature')
  writeFileSync(join(cwd, 'packages/core/README.md'), '# core\n')
  git('add', '.')
  git('commit', '-m', 'docs(core): update readme')
  git('push', '-u', 'origin', 'develop')
  assert.doesNotMatch(release('preview'), /acp-handoff:/)
  const prNoCore = release('prepare')
  assert.doesNotMatch(prNoCore, /acp-handoff/)
  assert.equal(
    JSON.parse(git('show', 'release/1.1.0:packages/core/package.json')).version,
    '0.1.0',
  )
  git('push', 'origin', ':release/1.1.0')
  git('branch', '-D', 'release/1.1.0')

  // 2. fix touching packages/core/src -> core bumps 0.1.0 -> 0.1.1
  writeFileSync(join(cwd, 'packages/core/src/index.ts'), 'export const v = 2\n')
  git('add', '.')
  git('commit', '-m', 'fix(core): handle edge case')
  git('push', 'origin', 'develop')
  assert.match(release('preview'), /acp-handoff: 0\.1\.0 -> 0\.1\.1/)
  const prFixCore = release('prepare')
  assert.match(prFixCore, /acp-handoff.*0\.1\.0.*0\.1\.1/)
  assert.equal(
    JSON.parse(git('show', 'release/1.1.0:packages/core/package.json')).version,
    '0.1.1',
  )
  git('switch', 'release/1.1.0')
  release('verify', 'release/1.1.0')
  git('switch', 'develop')
  git('push', 'origin', ':release/1.1.0')
  git('branch', '-D', 'release/1.1.0')

  // 3. feat touching packages/core/src -> core bumps 0.1.0 -> 0.2.0
  writeFileSync(join(cwd, 'packages/core/src/index.ts'), 'export const v = 3\n')
  git('add', '.')
  git('commit', '-m', 'feat(core): add helper')
  git('push', 'origin', 'develop')
  assert.match(release('preview'), /acp-handoff: 0\.1\.0 -> 0\.2\.0/)

  // 4. breaking change touching packages/core/src -> core bumps 0.1.0 -> 1.0.0
  writeFileSync(join(cwd, 'packages/core/src/index.ts'), 'export const v = 4\n')
  git('add', '.')
  git('commit', '-m', 'refactor(core): redesign api\n\nBREAKING CHANGE: new signature')
  git('push', 'origin', 'develop')
  assert.match(release('preview'), /acp-handoff: 0\.1\.0 -> 1\.0\.0/)

  // 5. manual pre-bump ahead of v1.0.0 -> do not double-bump
  writeFileSync(
    join(cwd, 'packages/core/package.json'),
    JSON.stringify({ name: 'acp-handoff', version: '0.5.0' }, null, 2) + '\n',
  )
  git('add', 'packages/core/package.json')
  git('commit', '-m', 'chore(core): set manual version 0.5.0')
  git('push', 'origin', 'develop')
  assert.doesNotMatch(release('preview'), /acp-handoff:/)
  const prManual = release('prepare')
  assert.doesNotMatch(prManual, /acp-handoff/)
  assert.equal(
    JSON.parse(git('show', 'release/2.0.0:packages/core/package.json')).version,
    '0.5.0',
  )
})
