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

// Neutralize terminal escape/control sequences before displaying output.
export function sanitizeTerminalText(text: string): string {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
}

const PATH_KEYS = new Set(['path', 'file_path', 'filePath', 'target_file'])

export function visibleLocations(
  locations?: ToolItem['locations'],
  content?: ToolItem['content'],
) {
  if (!locations?.length) return []
  const diffPaths = new Set(
    (content ?? []).flatMap((c) => (c.type === 'diff' ? [c.path] : [])),
  )
  if (!diffPaths.size) return locations
  return locations.filter((l) => !diffPaths.has(l.path))
}

export function isRedundantPathInput(
  rawInput: unknown,
  locations?: ToolItem['locations'],
): boolean {
  if (
    !locations?.length ||
    !rawInput ||
    typeof rawInput !== 'object' ||
    Array.isArray(rawInput)
  )
    return false
  const entries = Object.entries(rawInput as Record<string, unknown>).filter(
    ([, v]) => v !== undefined && v !== null && v !== '',
  )
  if (!entries.length) return false
  const paths = new Set(locations.map((l) => l.path))
  return entries.every(
    ([k, v]) => PATH_KEYS.has(k) && typeof v === 'string' && paths.has(v),
  )
}

export function flatToolEntries(value: unknown): [string, string][] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, v]) => v !== undefined && v !== null,
  )
  if (!entries.length || entries.length > 8) return null
  const rows: [string, string][] = []
  for (const [k, v] of entries) {
    if (typeof v === 'string') {
      if (v.includes('\n') || v.length > 160) return null
      rows.push([k, v])
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      rows.push([k, String(v)])
    } else {
      return null
    }
  }
  return rows
}

function append(blocks: ContentBlock[], block: ContentBlock) {
  const last = blocks.at(-1)
  if (last?.type === 'text' && block.type === 'text') last.text += block.text
  else blocks.push({ ...block })
}

function mergeTool(prior: ToolItem, next: ToolItem) {
  prior.sessionUpdate = next.sessionUpdate
  if (next.title != null) prior.title = next.title
  if (next.name != null) prior.name = next.name
  if (next.kind != null) prior.kind = next.kind
  if (next.status != null) prior.status = next.status
  if (next.content != null) prior.content = next.content
  if (next.locations != null) prior.locations = next.locations
  if (next.rawInput != null) prior.rawInput = next.rawInput
  if (next.rawOutput != null) prior.rawOutput = next.rawOutput
  if (next._meta !== undefined) prior._meta = next._meta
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
      tools.clear()
    }
    if (type === 'tool_call' || type === 'tool_call_update') {
      const prior = tools.get(e.toolCallId)
      if (prior) mergeTool(prior, e)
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
      // A message ID may span several visible timeline nodes. Only extend
      // the adjacent segment; in-place updates don't insert a new node.
      const prior = items.at(-1)
      let m = prior && 'blocks' in prior ? prior : undefined
      if (!m || m.sessionUpdate !== type || m.messageId !== e.messageId) {
        m = { ...e, blocks: [] }
        items.push(m)
      }
      append(m.blocks, e.content)
      continue
    }
    items.push(e)
  }
  return { items: items.filter((e) => !removed.has(e)), terminals }
}
