import type {
  PromptRequest,
  PromptResponse,
  SessionNotification,
  SessionUpdate,
} from '@agentclientprotocol/sdk'
import { createHash } from 'node:crypto'
import type { Conversation, Entry, HistorySource } from './index.js'

export interface AcpTarget {
  /** Unique agent instance/connection namespace, not a model's display name. */
  instance: string
  /** Optional human-facing attribution; never used to match a target. */
  label?: string
  sessionId: string
  /** Keep on resume. Rotate if the agent starts over with a reused session ID. */
  generation?: string
}

export function targetKey({ instance, sessionId, generation }: AcpTarget) {
  if (!instance || !sessionId) throw new Error('Missing ACP target identity')
  return JSON.stringify([instance, sessionId, generation ?? ''])
}

// Persist the boundary, not a second copy of the (possibly very large) handoff.
function inputKey(prefix: string, text: string) {
  const digest = createHash('sha256')
    .update(prefix, 'utf16le')
    .update(text, 'utf16le')
    .digest('hex')
  return `${prefix.length}:${digest}`
}

type Tool = Extract<
  SessionUpdate,
  { sessionUpdate: 'tool_call' | 'tool_call_update' }
>

// OpenCode exposes the MCP name in title only, with a single server separator.
const historyTool = /(?:^|__|^acp-history_)acp_history_(?:list|search|read)$/
export function isHistoryTool(name: string) {
  return historyTool.test(name)
}

/** Project only displayable ACP activity (including messages before tool calls).
 * The live client and a host replaying persisted updates use the same projection.
 */
export function activityRecorder(
  instance: string,
  share?: (update: Tool) => string | undefined,
) {
  const entries: Entry[] = []
  const lookups = new Set<string>()
  let message: { id?: string | null; parts: string[] } | undefined
  function flush() {
    if (!message) return
    entries.push({
      speaker: `Assistant (${instance})`,
      text: message.parts.join(''),
    })
    message = undefined
  }
  return {
    append(entry: Entry) {
      flush()
      entries.push(entry)
    },
    record(update: SessionUpdate) {
      switch (update.sessionUpdate) {
        case 'agent_message_chunk':
          if (update.content.type !== 'text') return
          if (message && message.id !== update.messageId) flush()
          message ??= { id: update.messageId, parts: [] }
          message.parts.push(update.content.text)
          break
        case 'tool_call':
        case 'tool_call_update': {
          flush()
          const { toolCallId, name, title, status } = update
          if (isHistoryTool(name ?? '') || isHistoryTool(title ?? ''))
            lookups.add(toolCallId)
          if (lookups.has(toolCallId)) break
          const detail = share?.(update)
          entries.push({
            speaker: `Tool (${instance})`,
            text: JSON.stringify({ toolCallId, name, title, status }),
            ...(detail !== undefined ? { detail } : {}),
          })
          break
        }
      }
    },
    finish() {
      flush()
      return entries
    },
  }
}

export class HandoffError extends Error {
  readonly actions: readonly string[]

  constructor(
    readonly state: 'not-sent' | 'uncertain',
    readonly deliveryId?: string,
    cause?: unknown,
  ) {
    super(
      state === 'not-sent'
        ? 'Target cannot accept the complete handoff. Nothing was sent.'
        : 'Complete handoff not confirmed. Reconcile the pending delivery before retrying.',
      { cause },
    )
    this.name = 'HandoffError'
    this.actions =
      state === 'not-sent'
        ? ['connect-history', 'switch-target', 'cancel']
        : ['verify-replay', 'ask-user', 'keep-pending']
  }
}

export interface AcpTurn {
  target: AcpTarget
  text: string
  /** Check access on each turn. Throw on revoked access, never fall back to inline. */
  history?: {
    revisionFor(target: AcpTarget, source: HistorySource): number | undefined
  }
  /** Only return details authorized for all participants in this conversation. */
  shareToolDetails?: (update: Tool) => string | undefined
  /** Optional host check against actual transport limits; never a truncation policy. */
  accepts?: (request: PromptRequest) => boolean
  send: (
    request: PromptRequest,
    observe: (notification: SessionNotification) => void,
    deliveryId: string,
  ) => Promise<PromptResponse>
}

/** Observe the active prompt only. Don't register this observer during history replay. */
export function prompt(
  conversation: Conversation,
  { target, text, send, shareToolDetails, history, accepts }: AcpTurn,
): Promise<PromptResponse> {
  const { instance, sessionId } = target
  function request(prefix?: string): PromptRequest {
    const blocks: PromptRequest['prompt'] = []
    if (prefix) blocks.push({ type: 'text', text: prefix })
    blocks.push({ type: 'text', text })
    return { sessionId, prompt: blocks }
  }
  return conversation.run(
    targetKey(target),
    async (prefix, deliveryId) => {
      const activity = activityRecorder(
        target.label ?? instance,
        shareToolDetails,
      )
      let active = true
      let result: PromptResponse
      try {
        result = await send(
          request(prefix),
          (notification) => {
            if (active && notification.sessionId === sessionId)
              activity.record(notification.update)
          },
          deliveryId,
        )
      } catch (error) {
        if (!prefix) throw error
        throw new HandoffError('uncertain', deliveryId, error)
      } finally {
        active = false
      }
      if (result.stopReason !== 'end_turn') {
        if (prefix && result.stopReason !== 'cancelled')
          throw new HandoffError('uncertain', deliveryId, result)
        return { result }
      }
      return {
        result,
        delivered: [{ speaker: 'User', text }, ...activity.finish()],
      }
    },
    {
      historyRevision: (source) => history?.revisionFor(target, source),
      replayKey: (prefix) => inputKey(prefix ?? '', text),
      beforeSend(prefix) {
        if (accepts && accepts(request(prefix)) !== true)
          throw new HandoffError('not-sent')
      },
    },
  )
}

/** Trusted adapter evidence, not a field guaranteed by ACP session/load. */
export interface ReplayReceipt {
  deliveryId: string
  messageId: string
  stopReason: PromptResponse['stopReason']
  /** The adapter verified the full replay of this turn, not a partial stream. */
  complete: boolean
}

/** Call only after the original sender has stopped and session/load succeeded.
 * Reconcile the final turn only. Never infer non-delivery from missing evidence.
 */
export function reconcileReplay(
  conversation: Conversation,
  {
    target,
    updates,
    receipt,
    shareToolDetails,
  }: Pick<AcpTurn, 'target' | 'shareToolDetails'> & {
    updates: readonly SessionNotification[]
    receipt?: ReplayReceipt
  },
) {
  const pending = conversation.outstanding()
  if (!pending) return 'no-pending'
  if (pending.target !== targetKey(target)) return 'wrong-target'
  if (
    !receipt ||
    pending.id !== receipt.deliveryId ||
    !receipt.messageId ||
    receipt.complete !== true ||
    receipt.stopReason !== 'end_turn'
  )
    return 'unconfirmed'

  const input: string[] = []
  const activity: SessionUpdate[] = []
  for (const { sessionId, update } of updates) {
    if (sessionId !== target.sessionId) continue
    if (update.sessionUpdate === 'user_message_chunk') {
      if (update.messageId !== receipt.messageId) {
        if (input.length) return 'ambiguous'
        continue
      }
      if (activity.length || update.content.type !== 'text') return 'ambiguous'
      input.push(update.content.text)
    } else if (input.length) activity.push(update)
  }
  if (!input.length || !pending.replayKey) return 'unconfirmed'
  const joined = input.join('')
  const boundary = Number(pending.replayKey.split(':', 1)[0])
  const text = joined.slice(boundary)
  if (inputKey(joined.slice(0, boundary), text) !== pending.replayKey)
    return 'input-mismatch'

  const recorder = activityRecorder(
    target.label ?? target.instance,
    shareToolDetails,
  )
  for (const update of activity) recorder.record(update)
  conversation.reconcile(pending.id, {
    delivered: true,
    entries: [{ speaker: 'User', text }, ...recorder.finish()],
  })
  return 'recovered'
}

/** Only for a complete, independently identified batch from a committed turn.
 * Never guess the source delivery from the currently active session.
 */
export function appendLateActivity(
  conversation: Conversation,
  {
    target,
    deliveryId,
    eventId,
    updates,
    shareToolDetails,
  }: Pick<AcpTurn, 'target' | 'shareToolDetails'> & {
    deliveryId: string
    eventId: string
    updates: readonly SessionNotification[]
  },
) {
  const recorder = activityRecorder(
    target.label ?? target.instance,
    shareToolDetails,
  )
  for (const { sessionId, update } of updates) {
    if (sessionId !== target.sessionId)
      throw new Error('Wrong session for late activity')
    recorder.record(update)
  }
  const entries = recorder.finish()
  if (!entries.length) return false
  return conversation.appendLate({
    target: targetKey(target),
    deliveryId,
    eventId,
    entries,
  })
}
