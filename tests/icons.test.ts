import test from 'node:test'
import assert from 'node:assert/strict'
import registry from '../src/registry.json' with { type: 'json' }
import { iconFor } from '../src/ui/icon-data.js'
import { discover } from '../src/infrastructure/discovery.js'

const url = /^https:\/\/cdn\.agentclientprotocol\.com\/registry\/v1\/latest\/[\w.-]+\.svg$/
const tags = new Set([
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

test('every registry entry has its official icon bundled as sanitized inline SVG', () => {
  assert.equal(registry.agents.length, 45)
  for (const a of registry.agents) {
    assert.match(a.icon, url)
    assert.equal(a.icon.split('/').pop(), a.id + '.svg')
    const data = iconFor(a.id)
    assert.ok(data, 'missing bundled icon ' + a.id)
    assert.match(data.v, /^0 0 [\d.]+ [\d.]+$/)
    assert.ok(data.b.length)
    assert.doesNotMatch(
      data.b,
      /<script|<style|<image|<svg|href|url\(|<!--|\?xml|\bon[a-z]+\s*=/i,
    )
    for (const m of data.b.matchAll(/<\/?([a-zA-Z][\w:.-]*)/g))
      assert.ok(tags.has(m[1].toLowerCase()), 'unexpected tag ' + m[1])
  }
})

test('manual agents, unknown ids and prototype keys use the default fallback', () => {
  for (const id of [undefined, null, '', '__proto__', 'constructor', 'manual'])
    assert.equal(iconFor(id), undefined)
})

test('discovery carries the official icon URL in its preset payload', async () => {
  const list = await discover([], [])
  const codex = list.find((a) => a.id === 'codex-acp')
  assert.equal(
    codex?.icon,
    'https://cdn.agentclientprotocol.com/registry/v1/latest/codex-acp.svg',
  )
})
