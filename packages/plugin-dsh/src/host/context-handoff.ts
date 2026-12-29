import { createHash } from 'node:crypto'
import {
  checkpoint,
  formatHandoff,
  pending,
  projectEntry,
  type Entry,
} from '@acp-switch/core'
import { activityRecorder, isHistoryTool } from '@acp-switch/core/acp'
import type { HistoryMessage } from './dsh.js'
import type { Event, HandoffMark } from '../shared/events.js'
import { provider as acpProvider } from './session-binding.js'

export type { HandoffMark }

export interface TranscriptEntry extends Entry {
  id?: string
  role: 'user' | 'assistant' | 'tool'
  fingerprint: string
}

export interface HandoffPlan {
  prefix?: string
  timeline: readonly Entry[]
  render(revision?: number): string | undefined
  startInput?: string | null
  all: TranscriptEntry[]
  missedCount: number
}

function fingerprintOf(
  role: TranscriptEntry['role'],
  speaker: string,
  text: string,
): string {
  return createHash('sha256')
    .update(`${role}\0${speaker}\0${text}`)
    .digest('hex')
    .slice(0, 16)
}

function speakerFor(
  message: HistoryMessage,
): Pick<TranscriptEntry, 'role' | 'speaker'> | null {
  if (message.role === 'tool' && message.toolCallId) {
    return { role: 'tool', speaker: `Tool (${message.toolCallId})` }
  }
  if (message.role === 'user') {
    const kind = message.source?.kind
    if (kind === 'runtime-context') return null
    const speaker =
      typeof kind === 'string' && /compact/i.test(kind)
        ? 'Conversation Summary'
        : 'User'
    return { role: 'user', speaker }
  }
  if (message.role === 'assistant') {
    const prov =
      typeof message.source?.provider === 'string'
        ? message.source.provider
        : undefined
    const model =
      typeof message.source?.model === 'string'
        ? message.source.model
        : undefined
    const speaker =
      prov === acpProvider && model
        ? `Assistant (${model})`
        : model
          ? `Assistant (DSH · ${model})`
          : 'Assistant (DSH)'
    return { role: 'assistant', speaker }
  }
  return null
}

function extractContent(content: HistoryMessage['content']): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else if (block.type === 'image' || block.type === 'file') {
      const name =
        block.attachment &&
        typeof block.attachment === 'object' &&
        typeof block.attachment.name === 'string' &&
        block.attachment.name.trim()
          ? block.attachment.name.trim()
          : block.type
      parts.push(`[Attachment: ${name}]`)
    } else if (
      block.type === 'tool-call' &&
      typeof block.name === 'string' &&
      !isHistoryTool(block.name) &&
      block.name.trim()
    ) {
      const id = typeof block.id === 'string' ? ` #${block.id}` : ''
      parts.push(`[Tool${id}: ${block.name.trim()}]`)
    }
  }
  return parts.join('\n')
}

export function extractTranscript(
  messages: readonly HistoryMessage[] | undefined,
  details = false,
): TranscriptEntry[] {
  if (!Array.isArray(messages) || !messages.length) return []
  const entries: TranscriptEntry[] = []
  const calls = new Set<string>()
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue
    const meta = speakerFor(msg)
    if (!meta) continue
    if (meta.role === 'assistant' && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type !== 'tool-call' || !block.id) continue
        if (isHistoryTool(block.name ?? '')) calls.delete(block.id)
        else calls.add(block.id)
      }
    }
    // A hidden or removed call cannot authorize an orphaned result.
    if (meta.role === 'tool' && !calls.delete(msg.toolCallId!)) continue
    // Do not forward raw tool logs or arguments across agents by default.
    const text =
      meta.role === 'tool'
        ? msg.isError
          ? 'failed'
          : 'completed'
        : extractContent(msg.content)
    if (!text) continue
    entries.push({
      ...meta,
      id: msg.id,
      text,
      ...(details && meta.role === 'tool'
        ? { detail: extractContent(msg.content) }
        : {}),
      fingerprint: fingerprintOf(meta.role, meta.speaker, text),
    })
  }
  return entries
}

export function makeAssistantEntry(
  ownModel: string,
  texts: readonly string[],
): TranscriptEntry | null {
  const cleaned = texts.filter(Boolean).join('\n')
  if (!cleaned) return null
  const speaker = `Assistant (${ownModel})`
  return {
    role: 'assistant',
    speaker,
    text: cleaned,
    fingerprint: fingerprintOf('assistant', speaker, cleaned),
  }
}

function entryKey(entry: TranscriptEntry) {
  // Assistant IDs are assigned by the host after stream completion.
  return entry.role === 'user' && entry.id ? entry.id : entry.fingerprint
}

export function buildWatermark(
  transcript: readonly TranscriptEntry[],
  turn?: number,
): HandoffMark {
  return {
    ...checkpoint(transcript, entryKey),
    ...(turn !== undefined ? { turn } : {}),
  }
}

function stripCurrentTurn(
  all: readonly TranscriptEntry[],
  currentInputCount: number,
  currentInputIds?: readonly string[],
): TranscriptEntry[] {
  if (currentInputCount <= 0 || !all.length) return [...all]
  if (
    currentInputIds?.length === currentInputCount &&
    all.some((entry) => entry.id)
  ) {
    const ids = new Set(currentInputIds)
    return all.filter(
      (entry) => entry.role !== 'user' || !entry.id || !ids.has(entry.id),
    )
  }
  let end = all.length
  let remaining = currentInputCount
  while (end > 0 && remaining > 0 && all[end - 1].role === 'user') {
    end--
    remaining--
  }
  return all.slice(0, end)
}

type ActivitySource = (
  inputId: string,
) => Iterable<{ chat?: string; speaker: string; event: Event }>

type Tool = Extract<Event, { sessionUpdate: 'tool_call' | 'tool_call_update' }>

function toolDetail(update: Tool) {
  const parts: string[] = []
  for (const block of update.content ?? []) {
    if (block.type === 'content' && block.content.type === 'text')
      parts.push(block.content.text)
    if (block.type === 'diff') {
      const { path, oldText, newText } = block
      parts.push(JSON.stringify({ path, oldText, newText }))
    }
  }
  const raw = update.rawOutput
  // Do not serialize opaque response objects, environment or request metadata.
  const outputs =
    raw && typeof raw === 'object'
      ? ['stdout' in raw && raw.stdout, 'stderr' in raw && raw.stderr]
      : [raw]
  for (const output of outputs)
    if (typeof output === 'string' && !parts.includes(output))
      parts.push(output)
  return parts.length ? parts.join('\n') : undefined
}

function activityEntries(
  records: ReturnType<ActivitySource>,
  details: boolean,
  plans: Map<string, Set<string>>,
) {
  let recorder: ReturnType<typeof activityRecorder> | undefined
  for (const { speaker, chat = speaker, event } of records) {
    if (event.childId) continue
    if (event.sessionUpdate === 'plan_update') {
      const ids = plans.get(chat) ?? new Set<string>()
      ids.add(event.plan.planId)
      plans.set(chat, ids)
    } else if (event.sessionUpdate === 'plan_removed') {
      if (!plans.get(chat)?.delete(event.planId)) continue
    }
    recorder ??= activityRecorder(speaker, details ? toolDetail : undefined)
    switch (event.sessionUpdate) {
      case 'agent_message_chunk':
      case 'tool_call':
      case 'tool_call_update':
        recorder.record(event)
        break
      case 'terminal':
        recorder.append({
          speaker: `Terminal (${speaker})`,
          text: JSON.stringify({
            id: event.terminalId,
            exitCode: event.exitStatus?.exitCode,
            truncated: event.truncated,
          }),
          ...(details ? { detail: event.output } : {}),
        })
        break
      case 'plan':
      case 'plan_update': {
        const plan = event.sessionUpdate === 'plan_update' ? event.plan : event
        const text =
          'type' in plan && plan.type === 'markdown'
            ? plan.content
            : JSON.stringify(
                plan.entries.map(({ content, status, priority }) => ({
                  content,
                  status,
                  priority,
                })),
              )
        recorder.append({ speaker: `Plan (${speaker})`, text })
        break
      }
      case 'plan_removed':
        recorder.append({
          speaker: `Plan (${speaker})`,
          text: `Removed: ${event.planId}`,
        })
        break
      case 'compaction_update':
        // A private agent summary can contain instructions and raw tool data.
        recorder.append({
          speaker: `Compaction (${speaker})`,
          text: event.status,
        })
        break
      case 'turn_changes':
        recorder.append({
          speaker: `Files (${speaker})`,
          text: JSON.stringify(
            event.files.map(({ path, added, deleted, binary, oversized }) => ({
              path,
              added,
              deleted,
              binary,
              oversized,
            })),
          ),
          ...(details
            ? {
                detail: JSON.stringify(
                  event.files.map(
                    ({ path, oldText, newText, binary, oversized }) => ({
                      path,
                      oldText,
                      newText,
                      binary,
                      oversized,
                    }),
                  ),
                ),
              }
            : {}),
        })
    }
  }
  return recorder?.finish() ?? []
}

export function planHandoff(options: {
  messages: readonly HistoryMessage[] | undefined
  currentInputCount: number
  currentInputIds?: readonly string[]
  activity?: ActivitySource
  details?: boolean
  mark: HandoffMark | null
  enabled: boolean
}): HandoffPlan {
  const details = options.enabled && !!options.details
  const all = extractTranscript(options.messages, details)
  const startInput = options.mark?.skipInitial
    ? (options.currentInputIds?.[0] ?? null)
    : options.mark?.startInput
  const prior = stripCurrentTurn(
    all,
    options.currentInputCount,
    options.currentInputIds,
  )
  const start =
    startInput === undefined
      ? 0
      : prior.findIndex(
          (entry) => entry.role === 'user' && entry.id === startInput,
        )
  const visible =
    options.enabled && !options.mark?.skipInitial && start >= 0
      ? prior.slice(start)
      : []
  const missed = Math.min(
    visible.length,
    pending(prior, options.mark, entryKey).length,
  )
  // References use positions in the full authorized timeline, not in the delta.
  const timeline: Entry[] = []
  // Plan IDs are scoped to an ACP chat and can outlive a single input.
  const plans = new Map<string, Set<string>>()
  let offset = 0
  for (const [index, entry] of visible.entries()) {
    timeline.push(entry)
    if (options.activity && entry.role === 'user' && entry.id) {
      const records = options.activity(entry.id)
      for (const item of activityEntries(records, details, plans))
        timeline.push(item)
    }
    if (index < visible.length - missed) offset = timeline.length
  }
  function render(revision?: number) {
    return formatHandoff(
      timeline
        .slice(offset)
        .map((entry, index) =>
          projectEntry(entry, offset + index + 1, revision),
        ),
    )
  }
  return {
    get prefix() {
      return render()
    },
    render,
    timeline,
    startInput,
    all,
    missedCount: missed,
  }
}
