import { createHash } from 'node:crypto'
import type { HistoryMessage } from './dsh.js'
import type { HandoffMark } from '../shared/events.js'
import { provider as acpProvider } from './session-binding.js'

export const MAX_HANDOFF_MESSAGES = 40
export const MAX_HANDOFF_CHARS = 20_000
export const MAX_SINGLE_ENTRY_CHARS = 4_000
const WATERMARK_TAIL = 4

export type { HandoffMark }

export interface TranscriptEntry {
  role: 'user' | 'assistant'
  speaker: string
  provider?: string
  model?: string
  text: string
  fingerprint: string
}

export interface HandoffPlan {
  prefix?: string
  all: TranscriptEntry[]
  missedCount: number
}

function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim()
}

function fingerprintOf(
  role: 'user' | 'assistant',
  speaker: string,
  text: string,
): string {
  return createHash('sha256')
    .update(`${role}\0${speaker}\0${text}`)
    .digest('hex')
    .slice(0, 16)
}

function speakerFor(message: HistoryMessage): {
  role: 'user' | 'assistant'
  speaker: string
  provider?: string
  model?: string
} | null {
  if (message.role === 'user') {
    const kind = message.source?.kind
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
    return { role: 'assistant', speaker, provider: prov, model }
  }
  return null
}

function extractContent(content: HistoryMessage['content']): string {
  if (typeof content === 'string') return normalizeText(content)
  if (!Array.isArray(content)) return ''
  const texts: string[] = []
  const attachments: string[] = []
  const tools: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      const cleaned = normalizeText(block.text)
      if (cleaned) texts.push(cleaned)
    } else if (block.type === 'image' || block.type === 'file') {
      const name =
        block.attachment &&
        typeof block.attachment === 'object' &&
        typeof block.attachment.name === 'string' &&
        block.attachment.name.trim()
          ? block.attachment.name.trim()
          : block.type
      attachments.push(`[Attachment: ${name}]`)
    } else if (
      block.type === 'tool-call' &&
      typeof block.name === 'string' &&
      block.name.trim()
    ) {
      const name = block.name.trim()
      if (!tools.includes(name) && tools.length < 8) tools.push(name)
    }
  }
  const parts = [...texts, ...attachments]
  if (tools.length) parts.push(`[Tools used: ${tools.join(', ')}]`)
  return normalizeText(parts.join('\n'))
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
    const text = extractContent(msg.content)
    if (!text) continue
    entries.push({
      ...meta,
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
  const cleaned = normalizeText(
    texts
      .map((item) => normalizeText(item))
      .filter(Boolean)
      .join('\n'),
  )
  if (!cleaned) return null
  const speaker = `Assistant (${ownModel})`
  return {
    role: 'assistant',
    speaker,
    provider: acpProvider,
    model: ownModel,
    text: cleaned,
    fingerprint: fingerprintOf('assistant', speaker, cleaned),
  }
}

export function buildWatermark(
  transcript: readonly TranscriptEntry[],
  turn?: number,
): HandoffMark {
  return {
    tail: transcript.slice(-WATERMARK_TAIL).map((entry) => entry.fingerprint),
    count: transcript.length,
    ...(turn !== undefined ? { turn } : {}),
  }
}

function stripCurrentTurn(
  all: readonly TranscriptEntry[],
  currentInputCount: number,
): TranscriptEntry[] {
  if (currentInputCount <= 0 || !all.length) return [...all]
  let end = all.length
  let remaining = currentInputCount
  while (end > 0 && remaining > 0 && all[end - 1].role === 'user') {
    end--
    remaining--
  }
  return all.slice(0, end)
}

function findSequenceEnd(
  entries: readonly TranscriptEntry[],
  tail: readonly string[],
  hintCount: number,
): number {
  if (!tail.length || entries.length < tail.length) return -1
  let best = -1
  let bestDist = Infinity
  for (let end = tail.length; end <= entries.length; end++) {
    let matched = true
    for (let i = 0; i < tail.length; i++) {
      if (entries[end - tail.length + i].fingerprint !== tail[i]) {
        matched = false
        break
      }
    }
    if (matched) {
      const dist = Math.abs(end - hintCount)
      if (dist <= bestDist) {
        best = end
        bestDist = dist
      }
    }
  }
  return best
}

function findMissedEntries(
  prior: readonly TranscriptEntry[],
  mark: HandoffMark | null,
  ownModel: string,
): TranscriptEntry[] {
  if (!prior.length) return []
  if (!mark) return [...prior]
  if (mark.skipInitial) return []
  if (mark.tail.length) {
    const exact = findSequenceEnd(prior, mark.tail, mark.count)
    if (exact >= 0) return prior.slice(exact)
    // Try matching progressively shorter suffixes if an earlier turn was trimmed.
    for (let len = mark.tail.length - 1; len >= 1; len--) {
      const shorter = findSequenceEnd(prior, mark.tail.slice(-len), mark.count)
      if (shorter >= 0) return prior.slice(shorter)
    }
  }
  // Fallback after DSH compaction/rewind: take everything after this agent's
  // most recent visible reply, or all compacted history if none remains.
  for (let i = prior.length - 1; i >= 0; i--) {
    const entry = prior[i]
    if (
      entry.role === 'assistant' &&
      entry.provider === acpProvider &&
      entry.model === ownModel
    ) {
      return prior.slice(i + 1)
    }
  }
  return [...prior]
}

function truncateEntry(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const suffix = '\n… [truncated]'
  const keep = Math.max(0, maxChars - suffix.length)
  return text.slice(0, keep).trimEnd() + suffix
}

export function formatHandoff(
  missed: readonly TranscriptEntry[],
  limits: {
    maxMessages?: number
    maxChars?: number
    maxEntryChars?: number
  } = {},
): string | undefined {
  if (!missed.length) return undefined
  const maxMessages = limits.maxMessages ?? MAX_HANDOFF_MESSAGES
  const maxChars = limits.maxChars ?? MAX_HANDOFF_CHARS
  const maxEntryChars = limits.maxEntryChars ?? MAX_SINGLE_ENTRY_CHARS

  const selected: string[] = []
  let used = 0
  for (
    let i = missed.length - 1;
    i >= 0 && selected.length < maxMessages;
    i--
  ) {
    const entry = missed[i]
    const body = truncateEntry(entry.text, maxEntryChars)
    const formatted = `${entry.speaker}:\n${body}`
    const cost = formatted.length + (selected.length ? 2 : 0)
    if (selected.length > 0 && used + cost > maxChars) break
    if (selected.length === 0 && formatted.length > maxChars) {
      const budget = Math.max(120, maxChars - entry.speaker.length - 2)
      selected.push(`${entry.speaker}:\n${truncateEntry(entry.text, budget)}`)
      used = selected[0].length
      break
    }
    selected.push(formatted)
    used += cost
  }
  selected.reverse()
  const omitted = missed.length - selected.length
  const lines = [
    '[Context Handoff]',
    'The following messages occurred in this same DSH conversation outside your ACP session (handled by DSH or another agent). Use them only as conversation background; respond directly to the user\'s latest message that follows.',
  ]
  if (omitted > 0) {
    lines.push(`(${omitted} earlier message(s) omitted for length)`)
  }
  lines.push('', selected.join('\n\n'), '', '[End of Context Handoff]')
  return lines.join('\n')
}

export function planHandoff(options: {
  messages: readonly HistoryMessage[] | undefined
  currentInputCount: number
  mark: HandoffMark | null
  ownModel: string
  enabled: boolean
}): HandoffPlan {
  const all = extractTranscript(options.messages)
  if (!options.enabled || !all.length) {
    return { all, missedCount: 0 }
  }
  const prior = stripCurrentTurn(all, options.currentInputCount)
  const missed = findMissedEntries(prior, options.mark, options.ownModel)
  const prefix = formatHandoff(missed)
  return { prefix, all, missedCount: missed.length }
}
