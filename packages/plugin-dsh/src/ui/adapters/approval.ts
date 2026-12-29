import type { VisibleQuestion } from '../../shared/events.js'
import type { Params } from '../../shared/contracts.js'
import type { ReactNode } from 'react'
import { permissionChoices } from '../../shared/permission.js'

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
  const choices = permissionChoices(q.params)
  if (!choices) return
  const actions = ({
    approve,
    reject,
  }: {
    approve: string
    reject: string
  }) => ({
    onAllow: () => send({ optionId: approve }),
    onReject: () => send({ optionId: reject }),
  })
  return {
    ...actions(choices),
    ...(choices.remember && { remember: actions(choices.remember) }),
  }
}
