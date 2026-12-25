import type {
  AcpPendingInteraction,
  Channel,
  Listener,
  PendingInteraction,
  UiContext,
} from '../types.js'
import { uiService } from './services.js'

export const ACP_QUESTION_KIND = 'acp-question'

export function selectAcpQuestion({
  pendingInteraction,
}: {
  pendingInteraction?: PendingInteraction | null
}): AcpPendingInteraction | null {
  return pendingInteraction && pendingInteraction.kind === ACP_QUESTION_KIND
    ? (pendingInteraction as AcpPendingInteraction)
    : null
}

// Mirror each channel's active question into DSH's pending-interaction domain
// so approvals take over the native composer slot outside the settings modal.
export function createApprovalPublisher(ctx: UiContext) {
  const publish = uiService(
    ctx,
    'uiSession',
  )?.registerPendingInteraction?.<AcpPendingInteraction>(() => 10)
  const active = new Map<string, { id: string; remove: Listener }>()
  const clear = (session: string) => {
    const prior = active.get(session)
    if (!prior) return
    active.delete(session)
    prior.remove()
  }
  const sync = (session: string, bus: Channel) => {
    if (!publish) return
    const state = bus.get()
    const next = !state.manage ? state.questions[0] : undefined
    const prior = active.get(session)
    if (!next) {
      clear(session)
      return
    }
    if (prior?.id === next.id) return
    clear(session)
    const remove = publish(
      {
        key: ACP_QUESTION_KIND + ':' + next.id,
        kind: ACP_QUESTION_KIND,
        sessionId: session,
        bus,
      },
      () => {
        if (active.get(session)?.id === next.id) active.delete(session)
      },
    )
    active.set(session, { id: next.id, remove })
  }
  return {
    available: !!publish,
    track(session: string, bus: Channel): Listener {
      if (!publish) return () => {}
      const unsubscribe = bus.subscribe(() => sync(session, bus))
      sync(session, bus)
      return () => {
        unsubscribe()
        clear(session)
      }
    },
    dispose() {
      for (const session of [...active.keys()]) clear(session)
    },
  }
}
