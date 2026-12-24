import { randomUUID } from 'node:crypto'
import { access, rename, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { problem } from '../../shared/check.js'

// A batch file can't be used as npm's script-shell on modern Windows Node.
// Preload only in npx-cli itself (not NODE_OPTIONS). Keep npm's own command
// escaping, PATH and stdio; redirect just its final lifecycle spawn.
export const npxPreload = `const cp = require('node:child_process')
const spawn = cp.spawn
const cwd = process.env.DSH_ACP_CWD
delete process.env.DSH_ACP_CWD
cp.spawn = function (file, args, options) {
  if (options?.env?.npm_lifecycle_event === 'npx') {
    options = { ...options, cwd, env: { ...options.env, PWD: cwd, INIT_CWD: cwd,
      NoDefaultCurrentDirectoryInExePath: '1' } }
  }
  return spawn(file, args, options)
}
`

export async function windowsNpx(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  isolated: string,
  workspace: string,
) {
  const dirs = (env.PATH ?? '').split(delimiter).filter(isAbsolute)
  const roots = isAbsolute(command) ? [dirname(command)] : dirs
  const locate = async (paths: string[], file: string) => {
    for (const dir of paths) {
      const path = join(dir, file)
      try {
        await access(path)
        return path
      } catch {}
    }
    throw problem('error.launch')
  }
  // Run the JS entry point beside the standard npx.cmd, never cmd /c with
  // concatenated user arguments. A global npm install can use PATH's Node.
  const cli = await locate(roots, 'node_modules/npm/bin/npx-cli.js')
  const node = await locate([...roots, ...dirs], 'node.exe')
  const preload = join(isolated, 'npx-cwd.cjs')
  const tmp = `${preload}.${randomUUID()}`
  await writeFile(tmp, npxPreload, { flag: 'wx', mode: 0o600 })
  await rename(tmp, preload)
  env.DSH_ACP_CWD = workspace
  return { command: node, args: ['--require', preload, cli, ...args] }
}
