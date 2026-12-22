import type { ToolCallUpdate, ContentBlock } from '@agentclientprotocol/sdk'
import type { StoredEvent, TerminalEvent } from '../../shared/events.js'
export type ToolItem = Omit<ToolCallUpdate, 'status'> & {
  seq: number
  sessionUpdate: 'tool_call' | 'tool_call_update'
  status?: ToolCallUpdate['status'] | 'cancelled'
}
type MessageItem = {
  seq: number
  sessionUpdate:
    'agent_message_chunk' | 'agent_thought_chunk' | 'user_message_chunk'
  messageId?: string | null
  blocks: ContentBlock[]
}
type Item =
  | ToolItem
  | MessageItem
  | Exclude<
      StoredEvent,
      {
        sessionUpdate: ToolItem['sessionUpdate'] | MessageItem['sessionUpdate']
      }
    >
export function project(events: StoredEvent[]) {
  const items: Item[] = [],
    tools = new Map<string, ToolItem>(),
    messages = new Map<string, MessageItem>(),
    terminals = new Map<string, TerminalEvent>()
  for (const e of events) {
    const type = e.sessionUpdate
    if (type === 'terminal') {
      terminals.set(e.terminalId, e)
      continue
    }
    if (
      type === 'user' ||
      type === 'stop' ||
      (type === 'user_message_chunk' && items.at(-1)?.sessionUpdate !== type)
    ) {
      messages.clear()
      tools.clear()
    }
    if (type === 'tool_call' || type === 'tool_call_update') {
      const prior = tools.get(e.toolCallId)
      if (prior) Object.assign(prior, e, { seq: prior.seq })
      else {
        const t = { ...e }
        tools.set(e.toolCallId, t)
        items.push(t)
      }
      continue
    }
    if (type === 'cancelling') {
      for (const t of tools.values())
        if (!['completed', 'failed'].includes(t.status ?? ''))
          t.status = 'cancelled'
      continue
    }
    if (
      type === 'agent_message_chunk' ||
      type === 'agent_thought_chunk' ||
      type === 'user_message_chunk'
    ) {
      const key = type + ' ' + e.messageId
      const prior = items.at(-1)
      let m = e.messageId
        ? messages.get(key)
        : prior && 'blocks' in prior
          ? prior
          : undefined
      if (!m || m.sessionUpdate !== type || m.messageId !== e.messageId) {
        m = { ...e, blocks: [] }
        items.push(m)
        messages.set(key, m)
      }
      const last = m.blocks.at(-1)
      if (last?.type === 'text' && e.content.type === 'text')
        last.text += e.content.text
      else m.blocks.push({ ...e.content })
      continue
    }
    items.push(e)
  }
  return { items, terminals }
}
