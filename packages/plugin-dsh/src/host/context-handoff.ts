import { createHash } from 'node:crypto'
import {
  checkpoint,
  formatHandoff,
  pending,
  type Entry,
} from '@acp-switch/core'
import { activityRecorder } from '@acp-switch/core/acp'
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
): TranscriptEntry[] {
  if (!Array.isArray(messages) || !messages.length) return []
  const entries: TranscriptEntry[] = []
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue
    const meta = speakerFor(msg)
    if (!meta) continue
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
) => Iterable<{ speaker: string; event: Event }>

function activityEntries(records: ReturnType<ActivitySource>) {
  let recorder: ReturnType<typeof activityRecorder> | undefined
  const changes: Entry[] = []
  for (const { speaker, event } of records) {
    if (event.childId) continue
    switch (event.sessionUpdate) {
      case 'agent_message_chunk':
      case 'tool_call':
      case 'tool_call_update':
        recorder ??= activityRecorder(speaker)
        recorder.record(event)
        break
      case 'turn_changes':
        changes.push({
          speaker: `Files (${speaker})`,
          text: JSON.stringify(
            event.files.map(({ path, added, deleted }) => ({
              path,
              added,
              deleted,
            })),
          ),
        })
    }
  }
  return [...(recorder?.finish() ?? []), ...changes]
}

export function planHandoff(options: {
  messages: readonly HistoryMessage[] | undefined
  currentInputCount: number
  currentInputIds?: readonly string[]
  activity?: ActivitySource
  mark: HandoffMark | null
  enabled: boolean
}): HandoffPlan {
  const all = extractTranscript(options.messages)
  if (!options.enabled || !all.length) {
    return { all, missedCount: 0 }
  }
  const prior = stripCurrentTurn(
    all,
    options.currentInputCount,
    options.currentInputIds,
  )
  const missed = pending(prior, options.mark, entryKey)
  // Only augment visible, missed turns. Never reconstruct a deleted branch
  // from timestamps, agent names or identical message text.
  const prefix = formatHandoff(
    missed.flatMap((entry) =>
      options.activity && entry.role === 'user' && entry.id
        ? [entry, ...activityEntries(options.activity(entry.id))]
        : [entry],
    ),
  )
  return { prefix, all, missedCount: missed.length }
}
