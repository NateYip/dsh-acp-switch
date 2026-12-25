import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { Service } from '../src/core/service.js'
import { executableName } from '../src/infrastructure/discovery.js'
import { npxPreload } from '../src/infrastructure/acp/windows-npx.js'

test('Windows discovery selects real launchers instead of adjacent POSIX scripts', () => {
  assert.equal(executableName('NPX.CMD', 'win32'), 'npx')
  assert.equal(executableName('uvx.exe', 'win32'), 'uvx')
  assert.equal(executableName('npx', 'win32'), '')
  assert.equal(executableName('npx.ps1', 'win32'), '')
})

test('Windows npx preload redirects only the final command with real offline npm', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'acp npm-')))
  const workspace = join(root, 'workspace & more')
  const isolated = join(root, 'isolated')
  const probe = join(isolated, 'probe.cjs')
  const helper = join(isolated, 'preload.cjs')
  const cli = resolve(
    dirname(process.execPath),
    process.platform === 'win32' ? '.' : '../lib',
    'node_modules/npm/bin/npx-cli.js',
  )
  mkdirSync(workspace)
  mkdirSync(isolated)
  writeFileSync(helper, npxPreload)
  writeFileSync(
    probe,
    'console.log(JSON.stringify([process.cwd(),process.env.PWD,process.env.INIT_CWD,...process.argv.slice(2)]))',
  )
  const result = execFileSync(
    process.execPath,
    [
      '--require',
      helper,
      cli,
      '--offline',
      '--yes',
      '-c',
      `node "${probe}" "two words" --login`,
    ],
    {
      cwd: isolated,
      env: {
        ...process.env,
        DSH_ACP_CWD: workspace,
        npm_config_cache: join(root, 'cache'),
      },
      encoding: 'utf8',
    },
  )
  assert.deepEqual(JSON.parse(result), [
    workspace,
    workspace,
    workspace,
    'two words',
    '--login',
  ])
})

test('real uvx installs a local wheel offline and runs it from the workspace', async (t) => {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const uvx = process.platform === 'win32' ? 'uvx.exe' : 'uvx'
  for (const file of [python, uvx]) {
    if (spawnSync(file, ['--version']).error?.message.includes('ENOENT'))
      return t.skip(`${file} unavailable`)
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'acp uvx-')))
  const wheel = join(root, 'acp_probe-1.0-py3-none-any.whl')
  const cwd = join(root, 'project A & B')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'uv.toml'), 'invalid project config!')
  const executable = execFileSync(
    python,
    [
      '-c',
      `
import sys, zipfile
print(sys.executable)
info = 'acp_probe-1.0.dist-info/'
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('acp_probe.py', '''import sys, json, os
def main():
    for line in sys.stdin:
        req = json.loads(line)
        if 'id' not in req: continue
        params = req['params']
        result = {'protocolVersion':params['protocolVersion'],'agentCapabilities':{}} if req['method']=='initialize' else {'sessionId': json.dumps([params['cwd'],os.getcwd(),os.getenv('PWD'),*sys.argv[1:]])}
        print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}),flush=True)
''')
    z.writestr(info+'METADATA', 'Metadata-Version: 2.1\\nName: acp-probe\\nVersion: 1.0\\n')
    z.writestr(info+'WHEEL', 'Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
    z.writestr(info+'entry_points.txt', '[console_scripts]\\nacp-probe = acp_probe:main\\n')
    z.writestr(info+'RECORD', ''.join(n+',,\\n' for n in z.namelist()))
`,
      wheel,
    ],
    { encoding: 'utf8' },
  ).trim()
  const service = new Service(join(root, 'state'))
  t.after(() => service.dispose())
  const agent = service.db.add({
    name: 'Real uvx',
    registryId: 'uvx-probe',
    command: uvx,
    args: [
      '--offline',
      '--no-index',
      '--python',
      executable,
      '--from',
      wheel,
      'acp-probe',
      'two words',
    ],
    env: {
      UV_CACHE_DIR: join(root, 'cache'),
      UV_TOOL_DIR: join(root, 'tools'),
      UV_TOOL_BIN_DIR: join(root, 'bin'),
      UV_PYTHON_DOWNLOADS: 'never',
    },
  })
  const row = await service.call('new', { agent: agent.id, cwd })
  assert.deepEqual(JSON.parse(row.sid), [cwd, cwd, cwd, 'two words'])
})
