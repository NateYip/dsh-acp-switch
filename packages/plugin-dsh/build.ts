import { build } from 'esbuild'
import { copyFile } from 'node:fs/promises'
import pkg from './package.json' with { type: 'json' }
await build({
  entryPoints: ['src/host/index.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22.15',
  outfile: 'dist/index.js',
  external: Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }),
})
await copyFile(
  new URL(import.meta.resolve('@acp-switch/core/relay')),
  'dist/relay.js',
)
await build({
  entryPoints: ['src/ui/index.tsx'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  outfile: 'dist/client.js',
  loader: { '.css': 'text' },
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives/client'],
  jsx: 'transform',
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: true,
  banner: {
    js: 'window.__ModuleLoader__.load({id:"dsh-acp-switch",factory(require){const module={exports:{}};const exports=module.exports;',
  },
  footer: { js: 'return module.exports;}});' },
})
