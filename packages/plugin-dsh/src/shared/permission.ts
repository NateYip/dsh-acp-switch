import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'
import type { VisibleQuestion } from './events.js'

// Fixed-action cards must preserve every choice, including the two persistent
// decisions. Use protocol kinds only, never localized labels or array order.
export function permissionChoices({ options }: RequestPermissionRequest) {
  const ids = new Map(options.map((option) => [option.kind, option.optionId]))
  if (ids.size !== options.length || new Set(ids.values()).size !== ids.size)
    return
  const approve = ids.get('allow_once')
  const reject = ids.get('reject_once')
  if (!approve || !reject) return
  if (ids.size === 2) return { approve, reject }
  const always = ids.get('allow_always')
  const never = ids.get('reject_always')
  if (ids.size === 4 && always && never)
    return { approve, reject, remember: { approve: always, reject: never } }
}

export function questionSummary(q: VisibleQuestion) {
  if (q.kind === 'permission') {
    const tc = q.params.toolCall
    const title = tc.title?.trim().replace(/^`([^`]+)`$/, '$1')
    const command = title || tc.name || tc.kind || ''
    const locations = (tc.locations ?? [])
      .map((l) => l.path + (l.line ? ':' + l.line : ''))
      .join(', ')
    const text = (tc.content ?? [])
      .map((c) =>
        c.type === 'content' && c.content.type === 'text' ? c.content.text : '',
      )
      .filter(Boolean)
      .join(' · ')
    return {
      command,
      detail: [tc.kind, locations, text].filter(Boolean).join(' · '),
    }
  }
  if (q.kind === 'local') {
    const p = q.params
    if ('path' in p) return { command: `${p.method} ${p.path}`, detail: '' }
    return {
      command: [p.command, ...(p.args ?? [])]
        .map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))
        .join(' '),
      detail: [p.cwd, p.env?.map((e) => `${e.name}=${e.value}`).join(' ')]
        .filter(Boolean)
        .join(' · '),
    }
  }
  return { command: '', detail: q.params.message }
}
