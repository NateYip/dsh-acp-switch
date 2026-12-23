import type {
  ActivityNodeData,
  ConversationLocation,
  ConversationMatch,
  ConversationNodeDefinition,
} from '../types.js'

export const ACP_ACTIVITY_KIND = 'acp-activity'

type ActivityState = {
  readonly turn: number
  readonly anchorSeq: number
  readonly closed: boolean
}

function turnNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

function locationOf(
  start?: ConversationMatch,
  matches: readonly ConversationMatch[] = [],
): ConversationLocation {
  return start?.location ?? matches[0]?.location ?? { kind: 'unresolved' }
}

// Mount one stable chat-flow node per turn at step/start so live ACP tool
// execution stays inside the conversation column from start to finish without
// jumping from the bottom dock into turnTail when the turn closes.
export const acpActivityDefinition: ConversationNodeDefinition<ActivityState> = {
  kind: ACP_ACTIVITY_KIND,
  target: 'chat',
  match(event) {
    if (event.type !== 'step/start' && event.type !== 'turn/end') return null
    const turn = turnNumber(event.data?.turn)
    if (turn === undefined) return null
    return {
      id: String(turn),
      role: event.type === 'step/start' ? 'start' : 'update',
    }
  },
  start(_context, match) {
    const turn = turnNumber(match.event.data?.turn) ?? 0
    return {
      turn,
      anchorSeq: match.event.seq + 0.01,
      closed: match.event.type === 'turn/end',
    }
  },
  update(context, match) {
    if (match.event.type === 'turn/end' && !context.state.closed)
      return { ...context.state, closed: true }
    return context.state
  },
  buildViewNode(context) {
    const state = context.state
    if (!state) return null
    const location = locationOf(context.start, context.matches)
    const closed =
      state.closed ||
      ((location.kind === 'turn' || location.kind === 'step') &&
        location.turn.status === 'closed')
    const data: ActivityNodeData = { turn: state.turn, closed }
    return {
      key: context.key,
      kind: ACP_ACTIVITY_KIND,
      id: context.id,
      target: 'chat',
      anchorSeq: state.anchorSeq,
      location,
      visibility: 'visible',
      groupTree: 'turn',
      data,
    }
  },
}
