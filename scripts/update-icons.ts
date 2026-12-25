// Developer-only snapshot. Inspect the diff before releasing.
// DSH's Web CSP blocks remote images, so official ACP Registry icons are
// sanitized into inline SVG data and bundled into dist/client.js.
import { readFile, writeFile } from 'node:fs/promises'

type Snapshot = { agents: { id: string; icon?: string }[] }
type IconData = { v: string; p?: Record<string, string>; b: string }
const snapshot: Snapshot = JSON.parse(
  await readFile(new URL('../packages/plugin-dsh/src/registry.json', import.meta.url), 'utf8'),
)
const tags = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'rect',
  'line',
  'polygon',
  'polyline',
  'ellipse',
  'text',
  'title',
  'defs',
  'clippath',
])
const attrs = new Set([
  'clip-rule',
  'cx',
  'cy',
  'd',
  'fill',
  'fill-opacity',
  'fill-rule',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'height',
  'letter-spacing',
  'opacity',
  'overflow',
  'points',
  'preserveAspectRatio',
  'r',
  'rx',
  'ry',
  'stroke',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'stroke-width',
  'text-anchor',
  'transform',
  'width',
  'x',
  'x1',
  'x2',
  'y',
  'y1',
  'y2',
])
const rootProps: Record<string, string> = {
  fill: 'fill',
  'fill-rule': 'fillRule',
  overflow: 'overflow',
  preserveAspectRatio: 'preserveAspectRatio',
}
// Metadata on the root <svg> that we deliberately drop (size, namespaces, editors).
const rootIgnored = new Set([
  'standalone',
  'version',
  'viewBox',
  'width',
  'height',
  'xmlns',
  'xmlns:xlink',
])
const ignored = new Set(['class', 'data-name', 'p-id', 't'])
const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
function pairs(raw: string, id: string, root = false) {
  const found = [...raw.matchAll(/([a-zA-Z][\w:.-]*)\s*=\s*"([^"]*)"/g)]
  const rest = raw.replace(/([a-zA-Z][\w:.-]*)\s*=\s*"[^"]*"/g, '').trim()
  if (rest.replace(/\/\s*$/, '').trim()) throw Error('Review attributes ' + id)
  return found.map(([, name, value]) => {
    if (!attrs.has(name) && !(root && rootIgnored.has(name)) && !ignored.has(name))
      throw Error('Review attribute ' + name + ' ' + id)
    if (/javascript:|url\(|<|>/i.test(value))
      throw Error('Review attribute value ' + id)
    return [name, value.replace(/\s+/g, ' ').trim()] as const
  }).filter(([name]) => !ignored.has(name))
}
function sanitize(id: string, source: string): IconData {
  const clean = source
    .replace(/<\?xml[^>]*\?>/gi, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
  if (/<script|<style|<image|<foreignObject|href\s*=|url\(|\bon[a-z]+\s*=/i.test(clean))
    throw Error('Unsafe SVG ' + id)
  const open = /^<svg\b([^>]*)>/i.exec(clean)
  if (!open || !/<\/svg>\s*$/i.test(clean)) throw Error('Unexpected SVG ' + id)
  const root = pairs(open[1], id, true)
  const v = root.find(([k]) => k === 'viewBox')?.[1]
  if (!v || !/^[\d.\s-]+$/.test(v)) throw Error('Missing viewBox ' + id)
  const p: Record<string, string> = {}
  for (const [key, value] of root)
    if (rootProps[key]) p[rootProps[key]] = value
  const body = clean.slice(open[0].length, clean.lastIndexOf('</svg>'))
  let out = '',
    cursor = 0,
    depth = 0
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][\w:.-]*)([^>]*)>/g)) {
    const tag = m[2].toLowerCase()
    if (!tags.has(tag) || tag === 'svg') throw Error('Review tag ' + tag + ' ' + id)
    out += escape(body.slice(cursor, m.index).trim())
    cursor = m.index + m[0].length
    if (m[1]) {
      if (--depth < 0) throw Error('Unbalanced SVG ' + id)
      out += '</' + tag + '>'
      continue
    }
    const list = pairs(m[3], id)
    const selfClosing = /\/\s*$/.test(m[3])
    out +=
      '<' +
      tag +
      list.map(([k, val]) => ' ' + k + '="' + escape(val) + '"').join('') +
      (selfClosing ? '/>' : '>')
    if (!selfClosing) depth++
  }
  out += escape(body.slice(cursor).trim())
  if (depth || !out) throw Error('Unbalanced SVG ' + id)
  return { v, ...(Object.keys(p).length ? { p } : {}), b: out }
}
const data: Record<string, IconData> = {}
for (const a of snapshot.agents) {
  if (!a.icon) throw Error('Missing official icon ' + a.id)
  const res = await fetch(a.icon, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw Error('Icon download failed ' + a.id)
  data[a.id] = sanitize(a.id, await res.text())
}
await writeFile(
  new URL('../packages/plugin-dsh/src/ui/icons.json', import.meta.url),
  JSON.stringify(data, null, 2) + '\n',
)
console.log('Wrote', Object.keys(data).length, 'official icons')
