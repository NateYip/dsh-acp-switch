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
type Update<K extends StoredEvent['sessionUpdate']> = Extract<
  StoredEvent,
  { sessionUpdate: K }
>

function append(blocks: ContentBlock[], block: ContentBlock) {
  const last = blocks.at(-1)
  if (last?.type === 'text' && block.type === 'text') last.text += block.text
  else blocks.push({ ...block })
}

// IDs live in a single ACP session. Group before projecting so identical
// tool, plan and message IDs in different transcripts cannot collide.
export function transcripts(events: StoredEvent[]) {
  const root: StoredEvent[] = []
  const children = new Map<string, StoredEvent[]>()
  const labels = new Map<
    string,
    { title?: string | null; parent?: string; state?: string }
  >()
  for (const e of events) {
    if (e.sessionUpdate === 'subagent_update') {
      const id = e.sessionId
      if (!children.has(id)) children.set(id, [])
      const prior = labels.get(id)
      labels.set(id, {
        title: e.title === undefined ? prior?.title : e.title,
        parent: e.childId,
        state: e.state === undefined ? prior?.state : e.state?.state,
      })
      if (e.state?.state === 'idle' && e.state.stopReason === 'cancelled')
        children
          .get(id)!
          .push({ sessionUpdate: 'cancelling', seq: e.seq, childId: id })
    }
    if (e.childId) {
      if (!children.has(e.childId)) children.set(e.childId, [])
      children.get(e.childId)!.push(e)
    } else root.push(e)
  }
  return { root, children, labels }
}
export function project(events: StoredEvent[]) {
  const items: Item[] = [],
    plans = new Map<string, Update<'plan_update'>>(),
    removed = new Set<Item>(),
    compactions = new Map<string, Update<'compaction_update'>>(),
    directed = new Map<string, Update<'session_message'>>(),
    tools = new Map<string, ToolItem>(),
    messages = new Map<string, MessageItem>(),
    terminals = new Map<string, TerminalEvent>()
  for (const e of events) {
    const type = e.sessionUpdate
    if (type === 'plan_update' || type === 'plan_removed') {
      const id = type === 'plan_update' ? e.plan.planId : e.planId
      const prior = plans.get(id)
      if (type === 'plan_removed') {
        if (prior) removed.add(prior)
        plans.delete(id)
      } else if (prior) prior.plan = e.plan
      else {
        const next = { ...e }
        plans.set(id, next)
        items.push(next)
      }
      continue
    }
    if (type === 'compaction_update' || type === 'compaction_summary_chunk') {
      let item = compactions.get(e.compactionId)
      if (!item) {
        item = {
          sessionUpdate: 'compaction_update',
          seq: e.seq,
          compactionId: e.compactionId,
          status: 'in_progress',
        }
        items.push(item)
        compactions.set(e.compactionId, item)
      }
      if (type === 'compaction_summary_chunk')
        append((item.summary ??= []), e.content)
      else {
        item.status = e.status
        if (e.summary !== undefined)
          item.summary = e.summary?.map((b) => ({ ...b })) ?? null
        if (e.error !== undefined) item.error = e.error
        if (e._meta !== undefined) item._meta = e._meta
      }
      continue
    }
    if (type === 'session_message' || type === 'session_message_chunk') {
      let item = directed.get(e.messageId)
      if (!item) {
        item = {
          sessionUpdate: 'session_message',
          seq: e.seq,
          messageId: e.messageId,
        }
        directed.set(e.messageId, item)
        items.push(item)
      }
      if (type === 'session_message_chunk')
        append((item.content ??= []), e.content)
      else {
        Object.assign(item, e, { seq: item.seq })
        if (e.content !== undefined)
          item.content = e.content?.map((b) => ({ ...b })) ?? null
      }
      continue
    }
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
        messages.clear()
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
      append(m.blocks, e.content)
      continue
    }
    items.push(e)
  }
  return { items: items.filter((e) => !removed.has(e)), terminals }
}
