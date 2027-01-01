import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import releaseIt from 'release-it'
import semver from 'semver'

const run = (cmd, ...args) =>
  execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
const git = (...args) => run('git', ...args)
const gh = (...args) => run('gh', ...args)
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const coreManifestPath = 'packages/core/package.json'
const manifest = read('package.json')
const index = read('docs/index.json')
const plugin = index.plugins.find((entry) => entry.name === manifest.name)
const { version } = manifest
const tag = `v${version}`
const head = git('rev-parse', 'HEAD')

const bumpRank = { patch: 1, minor: 2, major: 3 }

function bumpFromCommit(message) {
  const trimmed = message.trim()
  if (!trimmed) return null
  const [subject, ...rest] = trimmed.split(/\r?\n/)
  const match = /^([a-z]+)(?:\([^)]*\))?(!)?:\s/.exec(subject)
  if (!match) return null
  const [, type, bang] = match
  const body = rest.join('\n')
  if (bang || /^BREAKING[ -]CHANGE:/m.test(body)) return 'major'
  if (type === 'feat') return 'minor'
  if (type === 'fix' || type === 'perf' || type === 'revert') return 'patch'
  return null
}

function planCoreBump() {
  if (!existsSync(coreManifestPath)) return null
  const coreManifest = read(coreManifestPath)
  const current = coreManifest.version
  assert.equal(semver.valid(current), current)
  assert.equal(semver.prerelease(current), null)
  let previous
  try {
    previous = JSON.parse(git('show', `${tag}:${coreManifestPath}`)).version
  } catch {
    return null
  }
  if (semver.valid(previous) && semver.gt(current, previous)) return null
  const raw = git(
    'log',
    `${tag}..HEAD`,
    '--no-merges',
    '--format=%B%x1e',
    '--',
    'packages/core',
    ':(exclude)packages/core/tests',
  )
  let level = null
  for (const commit of raw.split('\x1e')) {
    const candidate = bumpFromCommit(commit)
    if (candidate && (!level || bumpRank[candidate] > bumpRank[level])) {
      level = candidate
    }
  }
  if (!level) return null
  return { name: coreManifest.name, from: current, to: semver.inc(current, level), level }
}

// release-it 19's npm plugin runs `npm version` even during a dry run.
const preview = () => releaseIt({ ci: true, 'dry-run': true })

function verify(branch) {
  assert.ok(
    ['release', 'hotfix'].some((type) => branch === `${type}/${version}`),
  )
  assert.equal(semver.valid(version), version)
  assert.equal(semver.prerelease(version), null)
  if (existsSync(coreManifestPath)) {
    const coreVersion = read(coreManifestPath).version
    assert.equal(semver.valid(coreVersion), coreVersion)
    assert.equal(semver.prerelease(coreVersion), null)
  }
  const entry = plugin.versions[0]
  assert.equal(entry.version, version)
  assert.equal(entry.engines.dsh, manifest.engines.dsh)
  assert.equal(entry.source.type, 'git')
  assert.equal(entry.source.url, plugin.repository.url)
  assert.match(entry.source.commit, /^[a-f0-9]{40}$/)
  git('merge-base', '--is-ancestor', entry.source.commit, head)
  // The index cannot refer to its own commit. Everything else must match.
  git(
    'diff',
    '--exit-code',
    entry.source.commit,
    head,
    '--',
    '.',
    ':(exclude)docs/index.json',
  )
}

function checkBranch(branch) {
  assert.equal(git('status', '--porcelain'), '', 'Commit local changes first')
  assert.equal(git('branch', '--show-current'), branch)
  git('fetch', 'origin', '--tags')
  assert.equal(
    head,
    git('rev-parse', `origin/${branch}`),
    `Sync ${branch} first`,
  )
}

async function prepare() {
  checkBranch('develop')
  const pending = gh(
    'pr',
    'list',
    '--base',
    'master',
    '--json',
    'url',
    '--jq',
    '.[].url',
  )
  if (pending) return console.log('Release already in review:', pending)
  git('merge-base', '--is-ancestor', 'origin/master', head)
  git('merge-base', '--is-ancestor', `${tag}^{commit}`, 'origin/master')
  assert.equal(
    JSON.parse(git('show', 'origin/master:package.json')).version,
    version,
    'Finish the previous release and back-merge master first',
  )

  const { version: next, changelog } = await preview()
  if (!next) return
  const coreBump = planCoreBump()
  const branch = `release/${next}`
  assert.ok(semver.gt(next, version))
  assert.ok(!plugin.versions.some((entry) => entry.version === next))
  assert.equal(
    git('ls-remote', 'origin', `refs/heads/${branch}`, `refs/tags/v${next}`),
    '',
    'Release branch or tag already exists; inspect it before retrying',
  )
  git('switch', '-c', branch)
  await releaseIt({
    ci: true,
    npm: { publish: false, versionArgs: ['--ignore-scripts'] },
  })
  assert.equal(read('package.json').version, next)
  const filesToStage = ['package.json', 'CHANGELOG.md']
  if (coreBump) {
    const coreManifest = read(coreManifestPath)
    coreManifest.version = coreBump.to
    writeFileSync(
      coreManifestPath,
      JSON.stringify(coreManifest, null, 2) + '\n',
    )
    filesToStage.push(coreManifestPath)
  }
  git('add', ...filesToStage)
  git('commit', '-m', `chore(release): prepare v${next}`)
  plugin.versions.unshift({
    version: next,
    publishTimestamp: Math.floor(Date.now() / 1000),
    source: {
      type: 'git',
      url: plugin.repository.url,
      commit: git('rev-parse', 'HEAD'),
    },
    engines: { dsh: manifest.engines.dsh },
  })
  writeFileSync('docs/index.json', JSON.stringify(index, null, 2) + '\n')
  git('add', 'docs/index.json')
  git('commit', '-m', `docs: list v${next} in plugin index`)
  git('push', '-u', 'origin', branch)
  git('switch', 'develop')
  const body = coreBump
    ? `${changelog}\n\n---\nAlso bumps \`${coreBump.name}\` from \`${coreBump.from}\` to \`${coreBump.to}\`.`
    : changelog
  console.log(
    gh(
      'pr',
      'create',
      '--base',
      'master',
      '--head',
      branch,
      '--title',
      `chore(release): v${next}`,
      '--body',
      body,
    ),
  )
}

function finish() {
  checkBranch('master')
  const prs = JSON.parse(
    gh('api', `repos/{owner}/{repo}/commits/${head}/pulls`),
  )
  const merged = prs.find(
    (pr) =>
      pr.merged_at &&
      pr.base.ref === 'master' &&
      pr.merge_commit_sha === head &&
      pr.head.repo?.full_name === pr.base.repo.full_name,
  )
  assert.ok(merged, 'Expected a merged release or hotfix PR on master')
  verify(merged.head.ref)
  if (!git('tag', '--list', tag)) git('tag', '-a', tag, head, '-m', tag)
  assert.equal(
    git('rev-parse', `${tag}^{commit}`),
    head,
    'Refusing to move an existing tag',
  )
  git('push', 'origin', `refs/tags/${tag}`)
  const releases = JSON.parse(gh('release', 'list', '--json', 'tagName'))
  if (!releases.some((release) => release.tagName === tag)) {
    const file = `${manifest.name}-${version}.tgz`
    const url = `${plugin.repository.url}/releases/download/${tag}/${file}`
    console.log(
      gh(
        'release',
        'create',
        tag,
        '--verify-tag',
        '--generate-notes',
        '--notes',
        [
          `### [预构建安装包 / Prebuilt plugin](${url})`,
          '',
          '```sh',
          `dsh plugin --profile web add ${url}`,
          '```',
          '',
          '安装后重新加载插件或重启 DSH。 / Reload the plugin or restart DSH.',
          '',
        ].join('\n'),
        '--title',
        tag,
      ),
    )
  }
  if (git('rev-list', '--count', 'origin/develop..HEAD') !== '0') {
    const existing = gh(
      'pr',
      'list',
      '--base',
      'develop',
      '--head',
      'master',
      '--json',
      'url',
      '--jq',
      '.[].url',
    )
    console.log(
      existing ||
        gh(
          'pr',
          'create',
          '--base',
          'develop',
          '--head',
          'master',
          '--title',
          `chore(release): back-merge ${tag}`,
          '--body',
          merged.html_url,
        ),
    )
  }
}

switch (process.argv[2]) {
  case 'preview': {
    const { version: next } = await preview()
    if (next) {
      const coreBump = planCoreBump()
      if (coreBump) {
        console.log(`${coreBump.name}: ${coreBump.from} -> ${coreBump.to}`)
      }
    }
    break
  }
  case 'prepare':
    await prepare()
    break
  case 'verify':
    verify(process.argv[3])
    break
  case 'finish':
    finish()
    break
  default:
    throw new Error('Expected preview, prepare, verify or finish')
}
