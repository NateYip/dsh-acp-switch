import type {
  PromptRequest,
  PromptResponse,
  SessionNotification,
  SessionUpdate,
} from '@agentclientprotocol/sdk'
import type { Conversation, Entry } from './index.js'

export interface AcpTarget {
  /** Unique agent instance/connection namespace, not a model's display name. */
  instance: string
  sessionId: string
}

type Tool = Extract<
  SessionUpdate,
  { sessionUpdate: 'tool_call' | 'tool_call_update' }
>

/** Project only displayable ACP activity (including messages before tool calls).
 * The live client and a host replaying persisted updates use the same projection.
 */
export function activityRecorder(
  instance: string,
  share?: (update: Tool) => string | undefined,
) {
  const entries: Entry[] = []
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
          const { toolCallId, title, status } = update
          entries.push({
            speaker: `Tool (${instance})`,
            text: JSON.stringify({
              toolCallId,
              title,
              status,
              details: share?.(update),
            }),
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

export interface AcpTurn {
  target: AcpTarget
  text: string
  /** Only return details authorized for all participants in this conversation. */
  shareToolDetails?: (update: Tool) => string | undefined
  send: (
    request: PromptRequest,
    observe: (notification: SessionNotification) => void,
  ) => Promise<PromptResponse>
}

/** Observe the active prompt only. Don't register this observer during history replay. */
export function prompt(
  conversation: Conversation,
  { target: { instance, sessionId }, text, send, shareToolDetails }: AcpTurn,
): Promise<PromptResponse> {
  const target = JSON.stringify([instance, sessionId])
  return conversation.run(target, async (prefix) => {
    const blocks: PromptRequest['prompt'] = []
    if (prefix) blocks.push({ type: 'text', text: prefix })
    blocks.push({ type: 'text', text })
    const activity = activityRecorder(instance, shareToolDetails)
    const result = await send({ sessionId, prompt: blocks }, (notification) => {
      if (notification.sessionId === sessionId)
        activity.record(notification.update)
    })
    if (result.stopReason !== 'end_turn') return { result }
    return {
      result,
      delivered: [{ speaker: 'User', text }, ...activity.finish()],
    }
  })
}
