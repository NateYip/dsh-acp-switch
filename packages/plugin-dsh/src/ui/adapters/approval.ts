import type { VisibleQuestion } from '../../shared/events.js'
import type { Params } from '../../shared/contracts.js'
import type { ReactNode } from 'react'

type Answer = Omit<Params<'answer'>, 'request'>
type Actions = { onAllow: () => Promise<void>; onReject: () => Promise<void> }
export type RenderApproval = (
  name: 'conversation.approval.card',
  input: Actions & {
    requestKey: string
    title: string
    description: string
    canAnswer: () => boolean
    remember?: Actions
  },
  options: { fallback: ReactNode },
) => ReactNode

// The shared card can express one-shot yes/no and, optionally, BOTH persistent
// decisions. Never invent an ACP option or interpret the agent's display name.
export function cardActions(
  q: VisibleQuestion,
  send: (answer: Answer) => Promise<void>,
) {
  if (q.kind === 'local')
    return {
      onAllow: () => send({ action: 'accept' }),
      onReject: () => send({ action: 'decline' }),
    }
  if (q.kind !== 'permission') return
  const options = q.params.options
  const byKind = new Map(options.map((o) => [o.kind, o.optionId]))
  if (byKind.size !== options.length || ![2, 4].includes(options.length)) return
  const allow = byKind.get('allow_once'),
    reject = byKind.get('reject_once')
  if (!allow || !reject) return
  const once = {
    onAllow: () => send({ optionId: allow }),
    onReject: () => send({ optionId: reject }),
  }
  if (options.length === 2) return once
  const always = byKind.get('allow_always'),
    never = byKind.get('reject_always')
  if (always && never)
    return {
      ...once,
      remember: {
        onAllow: () => send({ optionId: always }),
        onReject: () => send({ optionId: never }),
      },
    }
}
