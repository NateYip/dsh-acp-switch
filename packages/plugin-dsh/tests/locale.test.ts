import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { localizedMessage, rpcError } from '../src/ui/api/channel.js'
import { parseCommand } from '../src/shared/command.js'
import {
  dictionaries,
  display,
  installLocale,
  language,
  namespace,
  t,
  type AcpKey,
  type LocaleService,
} from '../src/ui/locales/index.js'

test('both ACP dictionaries have matching keys, placeholders and nonempty text', () => {
  const keys = Object.keys(dictionaries.zh) as AcpKey[]
  assert.deepEqual(Object.keys(dictionaries.en).sort(), keys.sort())
  for (const key of keys) {
    const [zh, en] = [dictionaries.zh[key], dictionaries.en[key]]
    for (const value of [zh, en]) {
      assert(value.trim(), key)
      assert.doesNotMatch(value, /[\u200b\ufeff]/u, key)
    }
    assert.doesNotMatch(en, /\p{Script=Han}/u, key)
    const params = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort()
    assert.deepEqual(params(en), params(zh), key)
  }
})

test('the client registers both languages and follows DSH switches without remounting', () => {
  let active = 'zh'
  let registered = false
  const listeners = new Set<() => void>()
  const service: LocaleService = {
    register(ns, dicts) {
      assert.equal(ns, namespace)
      assert.equal(dicts, dictionaries)
      assert(!registered)
      registered = true
      return () => {
        registered = false
      }
    },
    bind(ns) {
      assert.equal(ns, namespace)
      assert(registered)
      return (key, args) => {
        const dict = active === 'zh' ? dictionaries.zh : dictionaries.en
        return dict[key].replace(/\{(\w+)\}/g, (_, name) =>
          String(args?.[name]),
        )
      }
    },
    getLocale: () => ({ active }),
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  const changes: string[] = []
  const dispose = installLocale(service, () => changes.push(language()))
  const label = () => t('menu.switch', { name: 'A $& {name} 中文' })
  const failure = rpcError({ code: 'acp/loginRequired', message: 'fallback' })
  const external = rpcError({ code: 'agent/failed', message: '来自 Agent' })
  try {
    assert.equal(localizedMessage(failure), '请先完成 Agent 登录')
    assert.equal(display(label), '切换 Agent · A $& {name} 中文')
    for (active of ['en', 'en', 'ja', 'es', 'fr', 'de', 'pt', 'ru', 'zh']) {
      listeners.forEach((fn) => fn())
      assert.equal(language(), active)
      assert.equal(
        display(label),
        active === 'zh'
          ? '切换 Agent · A $& {name} 中文'
          : 'Switch agent · A $& {name} 中文',
      )
      assert.equal(localizedMessage(external), '来自 Agent')
      assert.equal(
        localizedMessage(failure),
        active === 'zh' ? '请先完成 Agent 登录' : 'Sign in to the agent first',
      )
      assert.throws(
        () => parseCommand(''),
        (e) => localizedMessage(e) === t('error.command'),
      )
    }
    assert.deepEqual(changes, ['en', 'ja', 'es', 'fr', 'de', 'pt', 'ru', 'zh'])
  } finally {
    dispose()
  }
  assert(!registered)
  assert.equal(listeners.size, 0)
})

test('client source keeps Chinese copy in the locale dictionaries', () => {
  const root = new URL('../src/ui/', import.meta.url)
  for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(path) || /^locales[\\/]/.test(path)) continue
    assert.doesNotMatch(
      readFileSync(new URL(path, root), 'utf8'),
      /\p{Script=Han}/u,
      path,
    )
  }
})
