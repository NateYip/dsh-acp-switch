import { t, language } from '../locales/index.js'
import type {
  Part,
  TerminalEvent,
  StoredEvent,
  VisibleQuestion,
  FormField,
} from '../../shared/events.js'
import type { Params } from '../../shared/contracts.js'
import type { Channel, OpenFile } from '../types.js'
import { followsFiles, usePreference } from '../hooks/use-session.js'
import {
  flatToolEntries,
  isRedundantPathInput,
  project,
  transcripts,
  visibleLocations,
  type ToolItem,
} from '../adapters/project-events.js'
import { CommandOutput, Difference, FileRead, Terminal } from './tool-blocks.js'
import { cardActions, type RenderApproval } from '../adapters/approval.js'
import React, { useState, useEffect, useRef, useMemo } from 'react'
import {
  Button,
  Input,
  Checkbox,
  DisclosureRow,
  MarkdownText,
  StateDot,
  Menu,
  IconApiOutlineRegular as ExecuteIcon,
  IconBrowseOutlineRegular as ReadIcon,
  IconChevronDownOutlineRegular as Down,
  IconCodeOutlineRegular as FallbackThinkIcon,
  IconEditOutlineRegular as EditIcon,
  IconGlobeOutlineRegular as NativeFetchIcon,
  IconSearchOutlineRegular as SearchIcon,
  IconSparkleRegular as DefaultToolIcon,
  IconThinkOutlineRegular as NativeThinkIcon,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
const ThinkIcon = NativeThinkIcon ?? FallbackThinkIcon
const FetchIcon = NativeFetchIcon ?? SearchIcon
const labels = () => ({
  code: { copyLabel: t('message.copy'), copiedLabel: t('message.copied') },
  footnotes: t('message.footnotes'),
})
const statuses = new Map([
  ['pending', 'message.pending'],
  ['in_progress', 'message.progress'],
  ['completed', 'message.completed'],
  ['failed', 'message.failed'],
  ['cancelled', 'message.cancelled'],
] as const)
const reasons = new Map([
  ['max_tokens', 'message.maxTokens'],
  ['max_turn_requests', 'message.maxTurns'],
  ['refusal', 'message.refused'],
  ['cancelled', 'message.cancelled'],
  ['error', 'message.executionFailed'],
] as const)
const priorities = new Map([
  ['high', 'message.priorityHigh'],
  ['medium', 'message.priorityMedium'],
  ['low', 'message.priorityLow'],
] as const)
function translated(
  map: ReadonlyMap<string, Parameters<typeof t>[0]>,
  value: string,
) {
  const key = map.get(value)
  return key && t(key)
}
const status = (value: string) => translated(statuses, value)
const reason = (value: string) => translated(reasons, value)
const priority = (value?: string | null) =>
  value ? translated(priorities, value) || value : null

function Block({
  b,
  prose = false,
  streaming = false,
}: {
  b: Part
  prose?: boolean
  streaming?: boolean
}) {
  if (b.type === 'text')
    return (
      <MarkdownText
        text={b.text}
        labels={labels()}
        variant={prose ? undefined : 'compact'}
        streaming={streaming}
        omitHtml
      />
    )
  if (
    b.type === 'image' &&
    b.data &&
    /^image\/(png|jpeg|webp|gif|avif)$/i.test(b.mimeType)
  )
    return (
      <>
        <img
          alt={b.name || t('message.image')}
          src={'data:' + b.mimeType + ';base64,' + b.data}
        />
        {b.uri && <small>{b.uri}</small>}
      </>
    )
  if (b.type === 'image' && b.uri) return <small>{b.uri}</small>
  if (b.type === 'audio' && b.data && /^audio\/[\w.+-]+$/i.test(b.mimeType))
    return <audio controls src={'data:' + b.mimeType + ';base64,' + b.data} />
  const r = b.type === 'resource' ? b.resource : b
  const title = 'title' in b && b.title ? b.title : undefined
  const description =
    'description' in b && b.description ? b.description : undefined
  const size = 'size' in b && typeof b.size === 'number' ? b.size : undefined
  return (
    <details>
      <summary>
        {title || b.name || r.uri || b.type}
        {b.start
          ? ' · L' + b.start + '–' + (b.end || t('message.lastLine'))
          : ''}
      </summary>
      <small>
        {[
          r.uri,
          r.mimeType,
          size != null ? `${size} B` : undefined,
          description,
        ]
          .filter(Boolean)
          .join(' · ')}
      </small>
      {'text' in r && r.text && (
        <FileRead text={r.text} path={b.name || r.uri} line={b.start} />
      )}
      {'blob' in r && r.blob && (
        <a
          download={b.name || 'attachment'}
          href={'data:application/octet-stream;base64,' + r.blob}
        >
          {t('message.attachment')}
        </a>
      )}
    </details>
  )
}
function toolIcon(kind?: string | null) {
  switch (kind) {
    case 'read':
      return <ReadIcon size={14} />
    case 'edit':
    case 'delete':
    case 'move':
      return <EditIcon size={14} />
    case 'search':
      return <SearchIcon size={14} />
    case 'fetch':
      return <FetchIcon size={14} />
    case 'execute':
      return <ExecuteIcon size={14} />
    case 'think':
      return <ThinkIcon size={14} />
    default:
      return <DefaultToolIcon size={14} />
  }
}

function thoughtSummary(blocks: Part[], live: boolean): string {
  const raw = blocks
    .filter((b): b is Extract<Part, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim()
  if (!raw) return ''
  let line = ''
  if (live) {
    let paragraphStart = 0
    const separator = /\r?\n(?:[\t ]*\r?\n)+/g
    while (true) {
      const next = separator.exec(raw)
      const end =
        next === null ? raw.length : next.index + next[0].indexOf('\n')
      const nl = raw.indexOf('\n', paragraphStart)
      if (nl !== -1 && nl <= end) {
        const candidate = raw.slice(paragraphStart, nl).trim()
        if (candidate) line = candidate
      }
      if (next === null) break
      paragraphStart = next.index + next[0].length
    }
  }
  if (!line) {
    const nl = raw.indexOf('\n')
    line = (nl === -1 ? raw : raw.slice(0, nl)).trim()
  }
  return line.replaceAll('**', '')
}

function hasPayload(value: unknown): boolean {
  if (value == null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

function Thought({
  blocks,
  live,
}: {
  blocks: Part[]
  live: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const summary = useMemo(() => thoughtSummary(blocks, live), [blocks, live])
  return (
    <DisclosureRow
      className="acp-thought"
      icon={<ThinkIcon size={14} />}
      title={t('message.thinking')}
      open={expanded}
      expandable={blocks.length > 0}
      onToggle={() => setExpanded((v) => !v)}
      running={live}
      expandOnRowClick
      previewChevron={blocks.length > 0}
      keepContentWhenOpen
      collapsedContent={
        !expanded && summary ? (
          <>
            <span className="acp-thought-sep" aria-hidden="true" />
            <span
              className="acp-thought-summary"
              data-streaming={live || undefined}
            >
              <span className="acp-thought-summary-text">{summary}</span>
            </span>
          </>
        ) : undefined
      }
    >
      <div className="acp-tool-body">
        {blocks.map((b, i) => (
          <Block key={i} b={b} streaming={live} />
        ))}
      </div>
    </DisclosureRow>
  )
}

function ToolPayload({ label, value }: { label: string; value: unknown }) {
  const rows = flatToolEntries(value)
  return (
    <div className="acp-tool-section">
      <small className="acp-tool-label">{label}</small>
      {rows ? (
        <dl className="acp-tool-kv">
          {rows.map(([k, v]) => (
            <React.Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </React.Fragment>
          ))}
        </dl>
      ) : (
        <pre>{JSON.stringify(value, null, 2)}</pre>
      )}
    </div>
  )
}

function Tool({
  item: tool,
  terminals,
  live,
  open,
  sessionLabels,
}: {
  live: boolean
  item: ToolItem
  terminals: Map<string, TerminalEvent>
  open: (path: string, line?: number | null) => void
  sessionLabels?: ReadonlyMap<
    string,
    { title?: string | null; parent?: string; state?: string }
  >
}) {
  const [expanded, setExpanded] = useState(false)
  const textOutput = (text: string, key: number | string) => {
    if (tool.kind === 'read')
      return (
        <FileRead
          key={key}
          text={text}
          path={tool.locations?.[0]?.path}
          line={tool.locations?.[0]?.line ?? 1}
        />
      )
    if (tool.kind === 'execute')
      return (
        <CommandOutput
          key={key}
          title={tool.title || t('message.execute')}
          output={text}
        />
      )
    return <Block key={key} b={{ type: 'text', text }} />
  }
  const pending =
    !tool.status || tool.status === 'in_progress' || tool.status === 'pending'
  const running = live && pending
  const locations = visibleLocations(tool.locations, tool.content)
  const showRawInput =
    hasPayload(tool.rawInput) &&
    !isRedundantPathInput(tool.rawInput, tool.locations)
  const showRawOutput = hasPayload(tool.rawOutput)
  const hasDetails = !!(
    (tool.name && tool.name !== tool.title) ||
    locations.length ||
    showRawInput ||
    tool.content?.length ||
    showRawOutput
  )
  const badge =
    !live && pending ? (
      <span className="acp-tool-status">{t('message.unconfirmed')}</span>
    ) : tool.status === 'failed' ? (
      <span className="acp-tool-status acp-error">{status('failed')}</span>
    ) : tool.status === 'cancelled' ? (
      <span className="acp-tool-status">{status('cancelled')}</span>
    ) : null
  return (
    <DisclosureRow
      className="acp-tool"
      icon={toolIcon(tool.kind)}
      title={tool.title || tool.name || tool.kind || t('message.tool')}
      open={expanded}
      expandable={hasDetails}
      onToggle={() => setExpanded((v) => !v)}
      running={running}
      expandOnRowClick
      previewChevron={hasDetails}
      keepContentWhenOpen
      collapsedContent={badge}
    >
      {hasDetails && (
        <div className="acp-tool-body">
          {tool.name && tool.name !== tool.title && <small>{tool.name}</small>}
          {locations.map((l, i) => (
            <Button
              size="sm"
              type="button"
              className="acp-path"
              key={i}
              onClick={() => open(l.path, l.line)}
            >
              {l.path}
              {l.line ? ':' + l.line : ''}
            </Button>
          ))}
          {showRawInput && (
            <ToolPayload label={t('message.input')} value={tool.rawInput} />
          )}
          {tool.content?.map((c, i) =>
            c.type === 'content' ? (
              c.content.type === 'text' ? (
                textOutput(c.content.text, i)
              ) : (
                <Block b={c.content} key={i} />
              )
            ) : c.type === 'diff' ? (
              <div key={i} className="acp-tool-section">
                <Button
                  size="sm"
                  className="acp-path"
                  type="button"
                  onClick={() => open(c.path)}
                >
                  {c.path}
                </Button>
                <Difference
                  path={c.path}
                  before={c.oldText}
                  after={c.newText}
                />
              </div>
            ) : c.type === 'session' ? (
              <small key={i}>
                {sessionLabels?.get(c.sessionId)?.title || c.sessionId}
              </small>
            ) : (
              <Terminal
                live={live}
                key={i}
                t={terminals.get(c.terminalId)}
                id={c.terminalId}
              />
            ),
          )}
          {showRawOutput &&
            (!tool.content?.length &&
            typeof tool.rawOutput === 'string' &&
            (tool.kind === 'read' || tool.kind === 'execute') ? (
              textOutput(tool.rawOutput, 'output')
            ) : (
              <ToolPayload label={t('message.output')} value={tool.rawOutput} />
            ))}
        </div>
      )}
    </DisclosureRow>
  )
}
type ActivityProps = {
  events: StoredEvent[]
  bus: Channel
  history?: boolean
  live?: boolean
  openFile?: OpenFile
}
export function Activity(props: ActivityProps) {
  const showChildren = usePreference(props.bus, 'showChildren')
  const { root, children, labels } = useMemo(
    () => transcripts(props.events),
    [props.events],
  )
  return (
    <>
      <Transcript {...props} events={root} sessionLabels={labels} />
      {showChildren &&
        [...children].map(([id, events]) => {
          const node = labels.get(id)
          const current =
            props.live &&
            ['running', 'requires_action'].includes(node?.state ?? '')
          return (
            <details className="acp-child" key={id}>
              <summary>
                {t('message.child')} · {node?.title || id}
                {node?.parent &&
                  ' · ' +
                    t('message.from', {
                      name: labels.get(node.parent)?.title || node.parent,
                    })}
              </summary>
              <Transcript
                {...props}
                live={!!current}
                events={events}
                subject={id}
                sessionLabels={labels}
              />
            </details>
          )
        })}
    </>
  )
}

export function Transcript({
  subject,
  events,
  bus,
  history = false,
  live = false,
  openFile,
  sessionLabels,
}: ActivityProps & {
  subject?: string
  sessionLabels?: ReadonlyMap<
    string,
    { title?: string | null; parent?: string; state?: string }
  >
}) {
  const follow = usePreference(bus, 'follow')
  const showUsage = usePreference(bus, 'showUsage')
  const last = useRef<string | undefined>(undefined)
  const open = (path: string, line?: number | null) =>
    openFile
      ? openFile(path, line ? { line } : undefined)
      : bus.openFile(path, line ?? undefined)
  const located = events.findLast(
    (e) => 'locations' in e && e.locations?.length,
  )
  const location =
    located && 'locations' in located ? located.locations?.at(-1) : undefined
  useEffect(() => {
    if (subject || !live || !location || !follow) return
    const { path, line } = location
    const key = path + ':' + line
    if (last.current === key) return
    let stale = false
    const timer = setTimeout(
      () =>
        bus
          .request('follow', { path })
          .then((file) => {
            if (!stale && file && followsFiles(bus.get())) {
              last.current = key
              bus.openFile(file, line ?? undefined)
            }
          })
          .catch(() => {}),
      180,
    )
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [subject, live, bus, follow, location?.path, location?.line])

  const { items, terminals } = useMemo(() => project(events), [events])
  const locale = language()
  const numbers = useMemo(
    () => new Intl.NumberFormat(locale, { maximumSignificantDigits: 21 }),
    [locale],
  )
  const plan = items.findLast((e) => e.sessionUpdate === 'plan')
  const usage = items.findLast((e) => e.sessionUpdate === 'usage_update')
  return (
    <div className="acp-activity">
      {items.map((e) => {
        switch (e.sessionUpdate) {
          case 'tool_call':
          case 'tool_call_update':
            return (
              <Tool
                live={live}
                key={e.seq}
                item={e}
                terminals={terminals}
                open={open}
                sessionLabels={sessionLabels}
              />
            )
          case 'plan_update':
            return (
              <section key={e.seq} className="acp-tint">
                <strong>
                  {t('message.plan')} · {e.plan.planId}
                </strong>
                {e.plan.type === 'markdown' ? (
                  <>
                    {e.plan.path && (
                      <Button
                        size="sm"
                        className="acp-path"
                        onClick={() => {
                          if (e.plan.type === 'markdown' && e.plan.path)
                            open(e.plan.path)
                        }}
                      >
                        {e.plan.path}
                      </Button>
                    )}
                    <Block b={{ type: 'text', text: e.plan.content }} />
                  </>
                ) : (
                  <ol>
                    {e.plan.entries.map((entry, i) => (
                      <li key={i}>
                        {[
                          status(entry.status) ?? entry.status,
                          priority(entry.priority),
                          entry.content,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            )
          case 'session_message':
            return (
              <section key={e.seq} className="acp-tint">
                <small>
                  {t('message.session')} ·{' '}
                  {e.senderSessionId === subject && subject
                    ? t('message.current')
                    : (sessionLabels?.get(e.senderSessionId ?? '')?.title ||
                        e.senderSessionId ||
                        t('message.source'))}{' '}
                  →{' '}
                  {e.recipientSessionId === subject && subject
                    ? t('message.current')
                    : (sessionLabels?.get(e.recipientSessionId ?? '')?.title ||
                        e.recipientSessionId ||
                        t('message.target'))}
                </small>
                {e.content?.map((b, i) => (
                  <Block b={b} key={i} />
                ))}
              </section>
            )
          case 'compaction_update':
            return (
              <details key={e.seq}>
                <summary>
                  {t('message.compact')} ·{' '}
                  {status(e.status) ??
                    t('message.unknown', { status: e.status })}
                </summary>
                {e.error && <p className="acp-error">{e.error}</p>}
                {e.summary?.map((b, i) => (
                  <Block key={i} b={b} />
                ))}
                {!e.summary?.length && !e.error && (
                  <small>{t('message.noSummary')}</small>
                )}
              </details>
            )
          case 'plan':
            if (e !== plan) return null
            return (
              <ol key={e.seq}>
                {e.entries.map((x, i) => (
                  <li key={i}>
                    {[
                      status(x.status) || x.status,
                      priority(x.priority),
                      x.content,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </li>
                ))}
              </ol>
            )
          case 'usage_update':
            if (!showUsage || (!history && e !== usage)) return null
            return (
              <small key={e.seq}>
                {t('message.context')} {numbers.format(e.used)} /{' '}
                {numbers.format(e.size)}{' '}
                {e.cost &&
                  numbers.format(e.cost.amount) + ' ' + e.cost.currency}
              </small>
            )
          case 'notice':
            return (
              <small key={e.seq}>
                {'message' in e
                  ? e.messageKey === 'error.externalComplete'
                    ? t(e.messageKey)
                    : e.message
                  : [e.title, e.description].filter(Boolean).join(' · ')}
              </small>
            )
          case 'user':
            return (
              <section className="acp-tint" key={e.seq}>
                <small>{t('message.you')}</small>
                {e.prompt_parts.map((b, i) => (
                  <Block key={i} b={b} />
                ))}
              </section>
            )
          case 'stop':
            return e.stopReason === 'end_turn' ? null : (
              <small key={e.seq}>{reason(e.stopReason) || e.stopReason}</small>
            )
          case 'cancelling':
            return live ? (
              <small key={e.seq}>{t('message.stopping')}</small>
            ) : null
          case 'agent_thought_chunk': {
            const activeThought = live && e === items.at(-1)
            return (
              <Thought
                key={e.seq}
                blocks={e.blocks}
                live={activeThought}
              />
            )
          }
          case 'user_message_chunk':
          case 'agent_message_chunk': {
            const prose = !history && e.sessionUpdate === 'agent_message_chunk'
            const streaming = prose && live && e === items.at(-1)
            return (
              <div key={e.seq} className={prose ? 'acp-prose' : undefined}>
                {history && (
                  <small>
                    {e.sessionUpdate === 'user_message_chunk'
                      ? t('message.you')
                      : 'Agent'}
                  </small>
                )}
                {e.blocks.map((b, i) => (
                  <Block key={i} b={b} prose={prose} streaming={streaming} />
                ))}
              </div>
            )
          }
          default:
            return null
        }
      })}
    </div>
  )
}
function permissionLabel(kind: string) {
  switch (kind) {
    case 'allow_once':
      return t('message.allow')
    case 'allow_always':
      return t('message.allowAlways')
    case 'reject_once':
      return t('message.rejectOnce')
    case 'reject_always':
      return t('message.rejectAlways')
    default:
      return kind
  }
}

function stripTicks(text?: string | null) {
  if (!text) return ''
  const trimmed = text.trim()
  return trimmed.length >= 2 &&
    trimmed.startsWith('`') &&
    trimmed.endsWith('`') &&
    !trimmed.slice(1, -1).includes('`')
    ? trimmed.slice(1, -1)
    : trimmed
}

function questionSummary(q: VisibleQuestion) {
  if (q.kind === 'permission') {
    const tc = q.params.toolCall
    const command = stripTicks(tc.title) || tc.name || tc.kind || ''
    const locations = (tc.locations ?? [])
      .map((l) => l.path + (l.line ? ':' + l.line : ''))
      .join(', ')
    const text = (tc.content ?? [])
      .map((c) =>
        c.type === 'content' && c.content.type === 'text' ? c.content.text : '',
      )
      .filter(Boolean)
      .join(' · ')
    const detail = [tc.kind, locations, text].filter(Boolean).join(' · ')
    return { command, detail }
  }
  if (q.kind === 'local') {
    const p = q.params
    const command =
      'path' in p
        ? `${p.method} ${p.path}`
        : `${p.command}${p.args?.length ? ' ' + p.args.join(' ') : ''}`
    const detail =
      'path' in p
        ? ''
        : [
            p.cwd,
            p.env?.length
              ? p.env.map((e) => `${e.name}=${e.value}`).join(' ')
              : '',
          ]
            .filter(Boolean)
            .join(' · ')
    return { command, detail }
  }
  return { command: '', detail: 'message' in q.params ? q.params.message : '' }
}

export function Question({
  q,
  respond,
  renderFactorySlot,
  canAnswer,
}: {
  q: VisibleQuestion
  renderFactorySlot?: RenderApproval
  canAnswer: () => boolean
  respond: (
    response: Omit<Params<'answer'>, 'request'>,
    native?: boolean,
  ) => Promise<void>
}) {
  const [submitting, setSubmitting] = useState(false)
  const actions = cardActions(q, (answer) => respond(answer, true))
  const { command, detail } = questionSummary(q)
  const warnings = [
    q.outsideRoot ? t('message.outsideRoot') : '',
    q.sensitiveTarget ? t('message.sensitiveTarget') : '',
  ].filter(Boolean)
  const scope = [q.agent, q.child, q.cwd].filter(Boolean).join(' · ')
  const nativeDescription = [command, detail, ...warnings, scope]
    .filter(Boolean)
    .join('\n')
  const nativeCard =
    actions && renderFactorySlot
      ? renderFactorySlot(
          'conversation.approval.card',
          {
            requestKey: q.id,
            title:
              q.kind === 'permission'
                ? t('message.allowTool')
                : t('message.allowLocal'),
            description: nativeDescription,
            canAnswer,
            ...actions,
          },
          { fallback: null },
        )
      : null
  if (nativeCard)
    return <div className="acp-ui acp-native-approval">{nativeCard}</div>

  const answer = (payload: Omit<Params<'answer'>, 'request'>) => {
    if (submitting || !canAnswer()) return
    setSubmitting(true)
    void respond(payload).catch(() => setSubmitting(false))
  }
  const p = q.params
  const schema =
    'mode' in p && p.mode === 'form' ? p.requestedSchema : undefined
  const url = 'mode' in p && p.mode === 'url' ? new URL(p.url) : null
  function submit(e: React.FormEvent<HTMLFormElement>) {
    if (!schema) return
    e.preventDefault()
    const data = new FormData(e.currentTarget),
      content: NonNullable<Params<'answer'>['content']> = Object.create(null)
    for (const [n, v] of Object.entries(schema.properties)) {
      const value = data.get(n)
      if (v.type === 'array') {
        if (data.has(n) || schema.required?.includes(n))
          content[n] = data.getAll(n).map(String)
        continue
      }
      if (value == null || (value === '' && !schema.required?.includes(n)))
        continue
      content[n] =
        v.type === 'string'
          ? String(value)
          : v.type === 'boolean'
            ? value === 'true'
            : Number(value)
    }
    answer({ action: 'accept', content })
  }
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    if (
      (e.target as Element).closest(
        'input, textarea, select, [contenteditable="true"]',
      )
    )
      return
    e.preventDefault()
    answer({ action: 'cancel' })
  }
  const rawPayload = q.kind === 'permission' ? q.params.toolCall : p
  return (
    <div className="acp-ui acp-approval-root">
      <section
        className="acp-question acp-card"
        onKeyDown={onKeyDown}
        aria-busy={submitting}
      >
        <div className="acp-card-strip">
          <StateDot state={submitting ? 'ongoing' : 'warning'} />
          <span>
            {q.agent} ·{' '}
            {q.kind === 'permission'
              ? t('message.permission')
              : q.kind === 'local'
                ? t('message.local')
                : t('message.info')}
          </span>
        </div>
        <div className="acp-card-body" tabIndex={0}>
          <div className="acp-card-title">
            {q.kind === 'permission'
              ? t('message.allowTool')
              : q.kind === 'local'
                ? t('message.allowLocal')
                : 'message' in p
                  ? p.message
                  : t('message.info')}
          </div>
          {command && <code className="acp-card-cmd">{command}</code>}
          {detail && q.kind !== 'elicitation' && (
            <p className="acp-card-desc">{detail}</p>
          )}
          {warnings.map((w, i) => (
            <strong key={i} className="acp-error">
              {w}
            </strong>
          ))}
          {'toolCallId' in p && p.toolCallId && (
            <small>{t('message.toolCallRef', { id: p.toolCallId })}</small>
          )}
          <small>
            {q.child && t('message.child') + ' · ' + q.child + ' · '}
            {q.cwd}
          </small>
          {q.kind === 'permission' || q.kind === 'local' ? (
            <details className="acp-raw-detail">
              <summary>{t('message.details')}</summary>
              <pre>{JSON.stringify(rawPayload, null, 2)}</pre>
            </details>
          ) : schema ? (
            <form id={'acp-form-' + q.id} onSubmit={submit}>
              <small>{t('message.warning')}</small>
              {Object.entries(schema.properties).map(([n, s]) => (
                <Field
                  key={n}
                  name={n}
                  s={s}
                  required={schema.required?.includes(n)}
                />
              ))}
            </form>
          ) : url ? (
            <>
              <b>
                {t('message.domain')} {url.host}
              </b>
              <pre dir="ltr">{'url' in p ? p.url : ''}</pre>
              {url.hostname.includes('xn--') && (
                <strong className="acp-error">{t('message.idn')}</strong>
              )}
              <small>{t('message.verify')}</small>
            </>
          ) : (
            <details className="acp-raw-detail">
              <summary>{t('message.details')}</summary>
              <pre>{JSON.stringify(p, null, 2)}</pre>
            </details>
          )}
        </div>
        <div className="acp-card-actions">
          <Button
            variant="toolbar"
            disabled={submitting}
            onClick={() => answer({ action: 'cancel' })}
          >
            {t('message.cancel')}
          </Button>
          <div className="acp-actions acp-permissions">
            {q.kind === 'permission' ? (
              q.params.options.map((o) => {
                const isReject =
                  o.kind === 'reject_once' || o.kind === 'reject_always'
                return (
                  <Button
                    key={o.optionId}
                    className={isReject ? 'acp-reject' : undefined}
                    title={permissionLabel(o.kind)}
                    variant={o.kind === 'allow_once' ? 'primary' : 'outline'}
                    disabled={submitting}
                    onClick={() => answer({ optionId: o.optionId })}
                  >
                    {o.name || permissionLabel(o.kind)}
                  </Button>
                )
              })
            ) : q.kind === 'local' ? (
              <>
                <Button
                  className="acp-reject"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => answer({ action: 'decline' })}
                >
                  {t('message.decline')}
                </Button>
                <Button
                  variant="primary"
                  disabled={submitting}
                  onClick={() => answer({ action: 'accept' })}
                >
                  {t('message.allow')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  className="acp-reject"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => answer({ action: 'decline' })}
                >
                  {t('message.decline')}
                </Button>
                {schema ? (
                  <Button
                    type="submit"
                    form={'acp-form-' + q.id}
                    variant="primary"
                    disabled={submitting}
                  >
                    {t('message.submit')}
                  </Button>
                ) : url ? (
                  <a
                    className="acp-open-link"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={url.href}
                    onClick={() => answer({ action: 'accept' })}
                  >
                    {t('message.open')}
                  </a>
                ) : (
                  <Button
                    variant="primary"
                    disabled={submitting}
                    onClick={() => answer({ action: 'accept' })}
                  >
                    {t('message.allow')}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}

function Field({
  name,
  s,
  required,
}: {
  name: string
  s: FormField
  required?: boolean
}) {
  const [opened, show] = useState(false)
  const [value, change] = useState(s.default ?? (s.type === 'array' ? [] : ''))
  const selected = Array.isArray(value) ? value : []
  const list = s.items || s
  const opts:
    | { const: string; title: string; description?: string | null }[]
    | undefined =
    s.type === 'boolean'
      ? [
          { const: 'true', title: t('message.yes') },
          { const: 'false', title: t('message.no') },
        ]
      : list.oneOf ||
        list.anyOf ||
        list.enum?.map((v, i) => ({
          const: v,
          title: list.enumNames?.[i] || v,
        }))
  const title = s.title || name
  return (
    <div className="acp-field">
      <span>
        {title}
        {required ? ' *' : ''}
      </span>
      <small>{s.description}</small>
      {s.type === 'array' ? (
        opts?.map((o) => (
          <React.Fragment key={o.const}>
            <Checkbox
              checked={selected.includes(o.const)}
              label={o.title || o.const}
              title={o.description ?? undefined}
              onChange={(checked) =>
                change(
                  checked
                    ? [...selected, o.const]
                    : selected.filter((v) => v !== o.const),
                )
              }
            />
            {selected.includes(o.const) && (
              <input type="hidden" name={name} value={o.const} />
            )}
          </React.Fragment>
        ))
      ) : opts ? (
        <>
          <Menu
            portal
            open={opened}
            onClose={() => show(false)}
            autoFocus
            compact
            maxVisibleRows={6}
            items={[
              ...(!required ? [{ id: '', label: t('message.skip') }] : []),
              ...opts.map((o) => ({ id: o.const, label: o.title || o.const })),
            ]}
            selectedId={String(value)}
            onSelect={(v) => {
              change(v)
              show(false)
            }}
            anchor={
              <Button
                size="sm"
                aria-label={title}
                variant="outline"
                onClick={() => show(!opened)}
              >
                {opts.find((o) => o.const === String(value))?.title ||
                  t('message.select')}
                <Down size={12} />
              </Button>
            }
          />
          {value !== '' && (
            <input type="hidden" name={name} value={String(value)} />
          )}
        </>
      ) : (
        <Input
          aria-label={title}
          name={name}
          required={required}
          defaultValue={String(s.default ?? '')}
          autoComplete="off"
          type={
            s.type !== 'string'
              ? 'number'
              : s.format === 'email'
                ? 'email'
                : s.format === 'date'
                  ? 'date'
                  : 'text'
          }
          minLength={s.minLength ?? undefined}
          maxLength={s.maxLength ?? undefined}
          min={s.minimum ?? undefined}
          max={s.maximum ?? undefined}
          step={s.type === 'integer' ? 1 : 'any'}
          placeholder={
            s.format === 'date-time'
              ? '2026-01-01T12:00:00+08:00'
              : s.format || ''
          }
        />
      )}
    </div>
  )
}
