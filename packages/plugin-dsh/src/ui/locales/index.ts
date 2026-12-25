import * as menu from './menu.js'
import * as settings from './settings.js'
import * as messages from './messages.js'
import * as session from './session.js'
import * as errors from './errors.js'
import * as agents from './agents.js'
import * as plugin from './plugin.js'

export const namespace = 'acp-switch'
export const dictionaries = {
  zh: {
    ...menu.zh,
    ...settings.zh,
    ...messages.zh,
    ...session.zh,
    ...errors.zh,
    ...agents.zh,
    ...plugin.zh,
  },
  en: {
    ...menu.en,
    ...settings.en,
    ...messages.en,
    ...session.en,
    ...errors.en,
    ...agents.en,
    ...plugin.en,
  },
}
export type AcpKey = keyof typeof dictionaries.zh
export type Translate = (
  key: AcpKey,
  params?: Record<string, unknown>,
) => string
export type DisplayText = string | (() => string)
export function display(value?: DisplayText | null) {
  return typeof value === 'function' ? value() : value
}

// The external client bundle uses local structural types for DSH services.
export interface LocaleService {
  register(ns: typeof namespace, dicts: typeof dictionaries): () => void
  bind(ns: typeof namespace): Translate
  getLocale(): { active: string }
  subscribe(listener: () => void): () => void
}

// One client factory owns the namespace. Never capture a translated string
// at module load: DSH's bound function resolves the language at call time.
let current: { service: LocaleService; translate: Translate } | undefined
export function installLocale(service: LocaleService, refresh: () => void) {
  const unregister = service.register(namespace, dictionaries)
  const binding = { service, translate: service.bind(namespace) }
  current = binding
  let active = language()
  const unsubscribe = service.subscribe(() => {
    if (active === language()) return
    active = language()
    refresh()
  })
  return () => {
    unsubscribe()
    if (current === binding) current = undefined
    unregister()
  }
}

export function language() {
  return current?.service.getLocale().active ?? 'zh'
}

export const t: Translate = (key, params) => {
  if (current) return current.translate(key, params)
  // Standalone adapters can also run outside the mounted client.
  return dictionaries.zh[key].replace(/\{(\w+)\}/g, (token, name) =>
    String(params?.[name] ?? token),
  )
}
