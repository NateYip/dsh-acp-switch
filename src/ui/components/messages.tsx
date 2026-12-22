import type {
  Part,
  TerminalEvent,
  StoredEvent,
  VisibleQuestion,
  FormField,
} from '../../shared/events.js'
import type { Params } from '../../shared/contracts.js'
import type { Channel, OpenFile } from '../types.js'
import { project, type ToolItem } from '../adapters/project-events.js'
import { diffLines } from 'diff'
import { useMemo } from 'react'
import React, { useState, useEffect, useRef } from 'react'
import {
  Button,
  Input,
  Checkbox,
  MarkdownText,
  StateDot,
  Menu,
  IconChevronDownOutlineRegular as Down,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
const labels = {
  code: { copyLabel: '复制', copiedLabel: '已复制' },
  footnotes: '脚注',
}
const status: Record<string, string> = {
  pending: '等待中',
  in_progress: '进行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}
const reasons: Record<string, string> = {
  max_tokens: '达到输出长度上限',
  max_turn_requests: '达到单轮请求上限',
  refusal: 'Agent 拒绝了请求',
  cancelled: '已取消',
  error: '执行失败',
}

function Block({ b }: { b: Part }) {
  if (b.type === 'text')
    return (
      <MarkdownText text={b.text} labels={labels} variant="compact" omitHtml />
    )
  if (
    b.type === 'image' &&
    /^image\/(png|jpeg|webp|gif|avif)$/i.test(b.mimeType)
  )
    return (
      <img
        alt={b.name || '图片'}
        src={'data:' + b.mimeType + ';base64,' + b.data}
      />
    )
  if (b.type === 'audio' && /^audio\/[\w.+-]+$/i.test(b.mimeType))
    return <audio controls src={'data:' + b.mimeType + ';base64,' + b.data} />
  const r = b.type === 'resource' ? b.resource : b
  return (
    <details>
      <summary>
        {b.name || r.uri || b.type}
        {b.start ? ' · L' + b.start + '–' + (b.end || '末行') : ''}
      </summary>
      <small>
        {r.uri} {r.mimeType}
      </small>
      {'text' in r && r.text && <pre>{r.text}</pre>}
      {'blob' in r && r.blob && (
        <a
          download={b.name || 'attachment'}
          href={'data:application/octet-stream;base64,' + r.blob}
        >
          下载附件
        </a>
      )}
    </details>
  )
}
function Difference({
  before,
  after,
}: {
  before?: string | null
  after: string
}) {
  const parts = useMemo(
    () =>
      (before?.length ?? 0) + after.length < 500000
        ? diffLines(before ?? '', after, { timeout: 40, maxEditLength: 2000 })
        : undefined,
    [before, after],
  )
  if (!parts)
    return (
      <>
        <pre className="minus">{before}</pre>
        <pre className="plus">{after}</pre>
      </>
    )
  return (
    <pre>
      {parts.map((part, i) => (
        <span
          key={i}
          className={part.added ? 'plus' : part.removed ? 'minus' : undefined}
        >
          {part.value}
        </span>
      ))}
    </pre>
  )
}
function Tool({
  item: t,
  terminals,
  open,
}: {
  item: ToolItem
  terminals: Map<string, TerminalEvent>
  open: (path: string, line?: number | null) => void
}) {
  return (
    <details className="acp-tool">
      <summary>
        <StateDot
          state={
            t.status === 'completed'
              ? 'done'
              : t.status === 'failed'
                ? 'error'
                : t.status === 'in_progress'
                  ? 'ongoing'
                  : 'idle'
          }
        />{' '}
        {t.title || t.kind || '工具调用'} · {status[t.status ?? ''] || '等待中'}
      </summary>
      {t.locations?.map((l, i) => (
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
      {t.rawInput != null && <pre>{JSON.stringify(t.rawInput, null, 2)}</pre>}
      {t.content?.map((c, i) =>
        c.type === 'content' ? (
          <Block b={c.content} key={i} />
        ) : c.type === 'diff' ? (
          <div key={i}>
            <Button
              size="sm"
              className="acp-path"
              type="button"
              onClick={() => open(c.path)}
            >
              {c.path}
            </Button>
            <Difference before={c.oldText} after={c.newText} />
          </div>
        ) : c.type === 'session' ? (
          <small key={i}>{c.sessionId}</small>
        ) : (
          <Terminal key={i} t={terminals.get(c.terminalId)} id={c.terminalId} />
        ),
      )}
      {t.rawOutput != null && <pre>{JSON.stringify(t.rawOutput, null, 2)}</pre>}
    </details>
  )
}
function Terminal({ t, id }: { t?: TerminalEvent; id: string }) {
  return (
    <div>
      {t?.truncated && <small>仅显示末尾输出</small>}
      <pre>{t?.output ?? id}</pre>
      {t?.exitStatus && (
        <small>已退出 · {t.exitStatus.signal || t.exitStatus.exitCode}</small>
      )}
    </div>
  )
}
export function Activity({
  events,
  bus,
  history = false,
  live = false,
  openFile,
}: {
  events: StoredEvent[]
  bus: Channel
  history?: boolean
  live?: boolean
  openFile?: OpenFile
}) {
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
    if (!live || !location || !bus.get().follow) return
    const { path, line } = location
    const key = path + ':' + line
    if (last.current === key) return
    let stale = false
    const timer = setTimeout(
      () =>
        bus
          .request('follow', { path })
          .then((file) => {
            if (!stale && file && bus.get().follow) {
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
  }, [live, bus, location?.path, location?.line])

  const { items, terminals } = useMemo(() => project(events), [events])
  const plan = items.findLast((e) => e.sessionUpdate === 'plan')
  const usage = items.findLast((e) => e.sessionUpdate === 'usage_update')
  return (
    <div className="acp-activity">
      {items.map((e) => {
        switch (e.sessionUpdate) {
          case 'tool_call':
          case 'tool_call_update':
            return (
              <Tool key={e.seq} item={e} terminals={terminals} open={open} />
            )
          case 'plan':
            if (!history && e !== plan) return null
            return (
              <ol key={e.seq}>
                {e.entries.map((x, i) => (
                  <li key={i}>
                    {status[x.status] || x.status} · {x.content}
                  </li>
                ))}
              </ol>
            )
          case 'usage_update':
            if (!history && e !== usage) return null
            return (
              <small key={e.seq}>
                上下文 {e.used} / {e.size}{' '}
                {e.cost && e.cost.amount + ' ' + e.cost.currency}
              </small>
            )
          case 'notice':
            return (
              <small key={e.seq}>
                {'message' in e
                  ? e.message
                  : [e.title, e.description].filter(Boolean).join(' · ')}
              </small>
            )
          case 'user':
            return (
              <section className="acp-tint" key={e.seq}>
                <small>你</small>
                {e.prompt_parts.map((b, i) => (
                  <Block key={i} b={b} />
                ))}
              </section>
            )
          case 'stop':
            return e.stopReason === 'end_turn' ? null : (
              <small key={e.seq}>{reasons[e.stopReason] || e.stopReason}</small>
            )
          case 'cancelling':
            return live ? <small key={e.seq}>正在停止…</small> : null
          case 'agent_thought_chunk':
            return (
              <details key={e.seq}>
                <summary>思考</summary>
                {e.blocks.map((b, i) => (
                  <Block key={i} b={b} />
                ))}
              </details>
            )
          case 'user_message_chunk':
          case 'agent_message_chunk':
            return (
              <div key={e.seq}>
                {history && (
                  <small>
                    {e.sessionUpdate === 'user_message_chunk' ? '你' : 'Agent'}
                  </small>
                )}
                {e.blocks.map((b, i) => (
                  <Block key={i} b={b} />
                ))}
              </div>
            )
          default:
            return null
        }
      })}
    </div>
  )
}
export function Question({
  q,
  respond,
}: {
  q: VisibleQuestion
  respond: (response: Omit<Params<'answer'>, 'request'>) => void
}) {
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
    respond({ action: 'accept', content })
  }
  return (
    <section className="acp-question">
      <strong>
        {q.agent} ·{' '}
        {q.kind === 'permission'
          ? '请求授权'
          : q.kind === 'local'
            ? '请求本机操作'
            : '请求信息'}
      </strong>
      <small>
        {q.cwd} {p.sessionId}
      </small>
      <p>
        {'message' in p
          ? p.message
          : 'toolCall' in p
            ? p.toolCall.title
            : p.method}
      </p>
      {q.kind === 'permission' ? (
        <>
          <pre>{JSON.stringify(q.params.toolCall, null, 2)}</pre>
          {q.params.options.map((o) => (
            <Button
              size="sm"
              key={o.optionId}
              onClick={() => respond({ optionId: o.optionId })}
            >
              {o.name} · {o.kind}
            </Button>
          ))}
        </>
      ) : (
        <>
          {schema ? (
            <form onSubmit={submit}>
              <small>请勿填写密码、支付信息或密钥。</small>
              {Object.entries(schema.properties).map(([n, s]) => (
                <Field
                  key={n}
                  name={n}
                  s={s}
                  required={schema.required?.includes(n)}
                />
              ))}
              <Button size="sm" type="submit" variant="primary">
                提交
              </Button>
            </form>
          ) : url ? (
            <>
              <b>目标域名 {url.host}</b>
              <pre dir="ltr">{'url' in p ? p.url : ''}</pre>
              {url.hostname.includes('xn--') && (
                <strong className="acp-error">
                  该地址包含国际化域名，请确认拼写
                </strong>
              )}
              <small>请核对完整地址，注意相似字符和 xn-- 域名。</small>
              <a
                target="_blank"
                rel="noopener noreferrer"
                href={url.href}
                onClick={() => respond({ action: 'accept' })}
              >
                同意并打开链接 ↗
              </a>
            </>
          ) : (
            <>
              <pre>{JSON.stringify(p, null, 2)}</pre>
              <Button size="sm" onClick={() => respond({ action: 'accept' })}>
                允许本次操作
              </Button>
            </>
          )}
          <Button size="sm" onClick={() => respond({ action: 'decline' })}>
            拒绝
          </Button>
        </>
      )}
      <Button size="sm" onClick={() => respond({ action: 'cancel' })}>
        取消
      </Button>
    </section>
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
          { const: 'true', title: '是' },
          { const: 'false', title: '否' },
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
              ...(!required ? [{ id: '', label: '不填写' }] : []),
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
                {opts.find((o) => o.const === String(value))?.title || '请选择'}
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
