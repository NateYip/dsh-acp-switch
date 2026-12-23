import type {
  ActivityNodeData,
  ConversationLocation,
  ConversationMatch,
  ConversationNodeDefinition,
} from '../types.js'

export const ACP_ACTIVITY_KIND = 'acp-activity'

type ActivityState = {
  readonly turn: number
  readonly startSeq: number
  readonly durableAssistantSeq?: number
  readonly liveAssistantSeq?: number
  readonly endSeq?: number
  readonly closed: boolean
}

const MATCHED_EVENTS = new Set([
  'step/start',
  'assistant/live-chunk',
  'assistant/message',
  'assistant/attempt',
  'step/end',
  'turn/end',
])

function minSeq(current: number | undefined, next: number): number {
  return current === undefined ? next : Math.min(current, next)
}

function applyMatch(
  state: ActivityState,
  type: string,
  seq: number,
): ActivityState {
  if (type === 'assistant/message' || type === 'assistant/attempt') {
    const durableAssistantSeq = minSeq(state.durableAssistantSeq, seq)
    return durableAssistantSeq === state.durableAssistantSeq
      ? state
      : { ...state, durableAssistantSeq }
  }
  if (type === 'assistant/live-chunk') {
    const liveAssistantSeq = minSeq(state.liveAssistantSeq, seq)
    return liveAssistantSeq === state.liveAssistantSeq
      ? state
      : { ...state, liveAssistantSeq }
  }
  if (type === 'step/end' || type === 'turn/end') {
    const endSeq = minSeq(state.endSeq, seq)
    const closed = state.closed || type === 'turn/end'
    return endSeq === state.endSeq && closed === state.closed
      ? state
      : { ...state, endSeq, closed }
  }
  return state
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

// Mount one stable chat-flow node per turn so live ACP tool execution stays
// inside the conversation column without jumping from the bottom dock.
// Anchor strictly after user/message (which follows step/start) and just
// before the assistant reply (after DSH's turn-process at assistantSeq - 0.1).
export const acpActivityDefinition: ConversationNodeDefinition<ActivityState> = {
  kind: ACP_ACTIVITY_KIND,
  target: 'chat',
  match(event) {
    if (!MATCHED_EVENTS.has(event.type)) return null
    const turn = turnNumber(event.data?.turn)
    if (turn === undefined) return null
    return {
      id: String(turn),
      role: event.type === 'step/start' ? 'start' : 'update',
    }
  },
  start(_context, match) {
    const turn = turnNumber(match.event.data?.turn) ?? 0
    const base: ActivityState = {
      turn,
      startSeq: match.event.seq,
      closed: match.event.type === 'turn/end',
    }
    return applyMatch(base, match.event.type, match.event.seq)
  },
  update(context, match) {
    return applyMatch(context.state, match.event.type, match.event.seq)
  },
  buildViewNode(context) {
    const state = context.state
    if (!state) return null
    const location = locationOf(context.start, context.matches)
    const closed =
      state.closed ||
      ((location.kind === 'turn' || location.kind === 'step') &&
        location.turn.status === 'closed')
    const endSeq =
      state.endSeq ??
      (location.kind === 'turn' || location.kind === 'step'
        ? location.turn.end?.seq
        : undefined)
    const assistantSeq = state.durableAssistantSeq ?? state.liveAssistantSeq
    const anchorSeq =
      assistantSeq !== undefined
        ? assistantSeq - 0.05
        : endSeq !== undefined
          ? endSeq - 0.05
          : closed
            ? state.startSeq + 0.01
            : Number.MAX_SAFE_INTEGER
    const data: ActivityNodeData = { turn: state.turn, closed }
    return {
      key: context.key,
      kind: ACP_ACTIVITY_KIND,
      id: context.id,
      target: 'chat',
      anchorSeq,
      location,
      visibility: 'visible',
      groupTree: 'turn',
      data,
    }
  },
}
