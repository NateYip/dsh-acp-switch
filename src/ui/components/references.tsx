import { t } from '../locales/index.js'
import type {
  UiContext,
  Channel,
  Scope,
  Props,
  FileReference,
} from '../types.js'
import type { FileItem } from '../../shared/events.js'
import { openFile } from '../adapters/open-file.js'
import React, { useState, useEffect } from 'react'
import {
  Button,
  Input,
  Switch,
  IconAgentsOutlineRegular as Agents,
  IconFolderOpenOutlineRegular as Folder,
  IconPaperclipOutlineRegular as Paperclip,
  IconChevronRightOutlineRegular as Next,
  IconChevronLeftOutlineRegular as Back,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { commandSource } from '../adapters/slash-commands.js'
import { agentIconComponent } from './icon.js'

const source = 'acp-file'
const display = (r: FileItem) =>
  '@"' + r.path + '"' + (r.start ? '#L' + r.start + '-L' + r.end : '')
function reference(session: string, file: FileItem) {
  const label =
    file.name + (file.start ? ' · L' + file.start + '–' + file.end : '')
  return {
    source,
    ref: JSON.stringify({ ...file, session }),
    label,
    appearance: 'file',
    clipboardText: display(file),
  }
}

export function registerSources(
  ctx: UiContext,
  channel: (id: string) => Channel,
) {
  const claim = ({ sessionId }: Scope) => ({
    name: 'acp',
    token: '/acp ',
    hint: t('message.search'),
    attachments: false,
    async submit(query: string) {
      channel(sessionId).show('browse', null, { query: query.trim() })
      return { kind: 'success' }
    },
  })
  const register = (
    src: Parameters<UiContext['inputTriggers']['registerSource']>[0],
  ) =>
    ctx.effect(
      () => ctx.inputTriggers.registerSource(src),
      'ACP input ' + src.name,
    )
  register(commandSource(channel, (id) => agentIconComponent(id, Agents)))
  register({
    trigger: '/',
    name: 'acp',
    showGroupTitle: false,
    async candidates(_, req) {
      return req.position === 'leading' &&
        'acp'.startsWith(req.query.toLowerCase())
        ? [
            {
              name: 'acp',
              label: '/acp',
              description: t('message.search'),
              icon: Agents,
            },
          ]
        : []
    },
    onPick: ({ session }) => ({ claim: claim(session) }),
    matchSpace: (session, token) =>
      token === '/acp' ? { claim: claim(session) } : undefined,
    matchClaim: async (session, token) =>
      token === '/acp' ? claim(session) : undefined,
    async matchEnter(session, line, _signal, envelope) {
      if (!/^\/acp(?:\s|$)/.test(line)) return
      if (envelope.attachments) throw Error(t('message.remove'))
      return { claim: claim(session) }
    },
  })
  register({
    trigger: '@',
    name: source,
    showGroupTitle: false,
    order: -10,
    async candidates({ sessionId }, { query, signal }) {
      const bus = channel(sessionId)
      if (!bus.get().selected || signal.aborted) return []
      const range = /#L(\d+)(?:-L?(\d+))?$/i.exec(query)
      const prefix = range ? query.slice(0, range.index) : query
      const files = await bus.request('complete', { prefix }).catch(() => [])
      if (signal.aborted) return []
      return files
        .filter((f) => !range || f.kind === 'text')
        .map((f) => {
          const data = range
            ? {
                ...f,
                start: Number(range[1]),
                end: Number(range[2] || range[1]),
              }
            : f
          return {
            name: f.name + (f.directory ? '/' : range?.[0] || ''),
            section: t('message.files'),
            icon: f.directory ? 'folder' : 'file',
            description: f.kind ? t(labels[f.kind]) : t('message.folder'),
            value: JSON.stringify(data),
            drill: f.directory,
          }
        })
    },
    onPick({ session, candidate }) {
      const f = JSON.parse(candidate.value!) as FileItem
      if (f.directory)
        return {
          text: (/\s/.test(f.path) ? '@"' : '@') + f.path,
          continue: true,
        }
      return { insert: reference(session.sessionId, f) }
    },
    openReference({ sessionId }, { ref }) {
      const f = JSON.parse(ref) as FileReference
      openFile(ctx, sessionId, f.path, f.start)
      return true
    },
    codec: {
      clipboardText: (ref) => display(JSON.parse(ref)),
      async serialize(ref, signal) {
        const f = JSON.parse(ref) as FileReference
        signal.throwIfAborted()
        const bus = channel(f.session)
        return bus.get().selected ? bus.request('reference', f) : display(f)
      },
    },
  })
}

const labels = {
  image: 'message.image',
  audio: 'message.audio',
  text: 'message.text',
  binary: 'message.binary',
  link: 'message.link',
} as const
export function Picker({ bus, s }: Props) {
  const [path, change] = useState(''),
    [files, set] = useState<FileItem[]>([]),
    [file, pick] = useState<FileItem | null>(null),
    [link, onlyLink] = useState(false),
    [binary, raw] = useState(false),
    [audio, filter] = useState(false)
  const [error, fail] = useState<
    'message.readError' | 'message.rangeError' | 'message.insertError'
  >()
  useEffect(() => {
    let active = true
    const id = setTimeout(
      () =>
        bus.request('complete', { prefix: path }).then(
          (list) => {
            if (active) {
              set(list)
              fail(undefined)
            }
          },
          () => {
            if (active) {
              set([])
              fail('message.readError')
            }
          },
        ),
      100,
    )
    return () => {
      active = false
      clearTimeout(id)
    }
  }, [path, bus])
  const visible = files.filter(
    (f) => !audio || f.directory || f.kind === 'audio',
  )
  const go = (path: string) => {
    change(path)
    pick(null)
    fail(undefined)
    raw(false)
    onlyLink(false)
  }
  if (file)
    return (
      <form
        className="acp-stack"
        onSubmit={(e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          const start = Number(form.get('start')),
            end = Number(form.get('end')) || start
          if (end && (!start || start > end)) return fail('message.rangeError')
          const ref = reference(s.session, {
            ...file,
            kind: link ? 'link' : binary ? 'binary' : file.kind,
            ...(start ? { start, end } : {}),
          })
          const input = bus.input()
          if (!input.canInsertReferences() || !input.addReferences([ref]))
            return fail('message.insertError')
          bus.close()
          requestAnimationFrame(() => input.focus())
        }}
      >
        <div className="acp-line">
          <Button size="sm" onClick={() => go(path)}>
            <Back size={14} />
            {t('message.back')}
          </Button>
        </div>
        <div>
          <strong>{file.name}</strong>
          <small>{file.path}</small>
        </div>
        <div className="acp-line">
          <span className="acp-grow">{t('message.onlyLink')}</span>
          <Switch
            checked={link}
            label={t('message.onlyLink')}
            onChange={onlyLink}
          />
        </div>
        {!link && file.kind === 'text' && (
          <>
            <div className="acp-line">
              <span className="acp-grow">{t('message.asBinary')}</span>
              <Switch
                label={t('message.asBinary')}
                checked={binary}
                onChange={raw}
              />
            </div>
            {!binary && (
              <div className="acp-line">
                <label>
                  {t('message.start')}
                  <Input
                    name="start"
                    type="number"
                    min="1"
                    placeholder={t('message.entire')}
                  />
                </label>
                <label>
                  {t('message.end')}
                  <Input
                    type="number"
                    name="end"
                    min="1"
                    placeholder={t('message.same')}
                  />
                </label>
              </div>
            )}
          </>
        )}
        <small>{t('message.limits')}</small>
        {error && <small className="acp-error">{t(error)}</small>}
        <div className="acp-actions">
          <Button type="submit" variant="primary">
            {t('message.insert')}
          </Button>
        </div>
      </form>
    )
  return (
    <div className="acp-stack">
      <Input
        data-modal-autofocus
        value={path}
        onChange={(e) => go(e.target.value)}
        placeholder={t('message.path')}
        icon={<Folder size={16} />}
      />
      <div className="acp-line">
        <small className="acp-grow acp-cut" title={s.cwd}>
          {s.cwd}
        </small>
        {t('message.onlyAudio')}
        <Switch
          label={t('message.onlyAudio')}
          checked={audio}
          onChange={filter}
        />
      </div>
      <div className="acp-list">
        {!visible.length && (
          <div className="acp-empty">
            {error ? t(error) : t('message.noMatches')}
          </div>
        )}
        {visible.map((f) => (
          <button
            type="button"
            className="acp-item"
            key={f.path}
            onClick={() => (f.directory ? go(f.path) : pick(f))}
          >
            {f.directory ? <Folder size={16} /> : <Paperclip size={16} />}
            <span className="acp-grow acp-cut">{f.name}</span>
            <small>{f.kind && t(labels[f.kind])}</small>
            <Next size={14} />
          </button>
        ))}
      </div>
    </div>
  )
}
