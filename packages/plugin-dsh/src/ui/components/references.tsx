import { t } from '../locales/index.js'
import type {
  UiContext,
  Channel,
  State,
  Scope,
  FileReference,
} from '../types.js'
import type { FileItem } from '../../shared/events.js'
import { openFile } from '../adapters/open-file.js'
import { IconAgentsOutlineRegular as Agents } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { commandSource } from '../adapters/slash-commands.js'
import { agentIconComponent } from './icon.js'

const source = 'acp-file'
const display = (r: FileItem) =>
  '@"' + r.path + '"' + (r.start ? '#L' + r.start + '-L' + r.end : '')
function supported(state: State, { kind }: FileItem) {
  if (kind !== 'image' && kind !== 'audio') return true
  return !state.offline && state.selectedPromptCapabilities?.[kind] === true
}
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
      const { selected } = bus.get()
      if (!selected || signal.aborted) return []
      const range = /#L(\d+)(?:-L?(\d+))?$/i.exec(query)
      const prefix = range ? query.slice(0, range.index) : query
      const files = await bus.request('complete', { prefix }).catch(() => [])
      const state = bus.get()
      if (signal.aborted || state.selected?.id !== selected.id) return []
      return files
        .filter((f) => (!range || f.kind === 'text') && supported(state, f))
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
      const state = channel(session.sessionId).get()
      if (!state.selected || !supported(state, f)) return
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
