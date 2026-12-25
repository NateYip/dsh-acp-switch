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
  readonly durableInterrupted?: boolean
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

function isVisibleLiveChunk(data?: Record<string, unknown>): boolean {
  const chunk = data?.chunk as Record<string, unknown> | undefined
  if (!chunk || typeof chunk !== 'object') return true
  const type = chunk.type
  if (type === 'text-delta' || type === 'reasoning-delta')
    return typeof chunk.text === 'string' && chunk.text.length > 0
  if (type === 'block-end') {
    const block = chunk.block as Record<string, unknown> | undefined
    if (!block || block.type === 'tool-call') return false
    if (block.type === 'text' || block.type === 'reasoning')
      return typeof block.text === 'string' && block.text.length > 0
    return true
  }
  return false
}

function applyMatch(
  state: ActivityState,
  type: string,
  seq: number,
  data?: Record<string, unknown>,
): ActivityState {
  if (type === 'assistant/message' || type === 'assistant/attempt') {
    const durableAssistantSeq = minSeq(state.durableAssistantSeq, seq)
    const durableInterrupted =
      state.durableInterrupted ||
      (type === 'assistant/message' && data?.interrupted === true)
    return durableAssistantSeq === state.durableAssistantSeq &&
      durableInterrupted === state.durableInterrupted
      ? state
      : { ...state, durableAssistantSeq, durableInterrupted }
  }
  if (type === 'assistant/live-chunk') {
    if (!isVisibleLiveChunk(data)) return state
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
    return applyMatch(base, match.event.type, match.event.seq, match.event.data)
  },
  update(context, match) {
    return applyMatch(
      context.state,
      match.event.type,
      match.event.seq,
      match.event.data,
    )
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
    // Match DSH assistant-step's own anchor rule: interrupted messages move to
    // their durable seq, while normal settled messages retain firstVisibleSeq
    // during the live session and fall back to durable seq on history reload.
    const assistantSeq = state.durableInterrupted
      ? (state.durableAssistantSeq ?? state.liveAssistantSeq)
      : (state.liveAssistantSeq ?? state.durableAssistantSeq)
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
