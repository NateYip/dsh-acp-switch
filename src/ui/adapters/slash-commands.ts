// The stored DSH command token is deliberately distinct from both a native
// command and the text sent to the agent. It also survives draft restoration.
import { t } from '../locales/index.js'
import type {
  Scope,
  Channel,
  Listener,
  SelectionEvent,
  Search,
  Attachment,
  State,
  Editor,
  Inputs,
} from '../types.js'
import type { AvailableCommand } from '@agentclientprotocol/sdk'
import type { FC } from 'react'
export type CommandBus = Pick<
  Channel,
  'get' | 'refresh' | 'watchCommands' | 'serializeReference' | 'update'
> & {
  input(): Pick<Editor, 'state'>
  request(method: 'command', data: Inputs['command']): Promise<void>
}
const prefix = '/acp:'
const stale = () => t('session.staleCommand')

function commands(s: State) {
  return s.selected && !s.offline && s.commandRevision
    ? (s.availableCommands ?? [])
    : []
}

function find(s: State, token: string) {
  if (!token.startsWith(prefix)) return
  return commands(s).find((c) => c.name === token.slice(prefix.length))
}

// DSH serializes the attachment rail for command claims, but leaves inline
// reference chips in the args as clipboard text. Use the owning sources'
// codecs on actual chip spans only, just like the normal prompt path.
async function serializeArgs(bus: CommandBus, actx: unknown, args: string) {
  const { draft, occurrences } = bus.input().state.getSnapshot()
  if (!occurrences.length) return args
  const start = draft.length - args.length
  const signal = new AbortController().signal
  let result = '',
    offset = 0
  for (const ref of occurrences) {
    const at = ref.offset - start
    if (at < offset || args.slice(at, at + ref.length) !== ref.clipboardText)
      throw Error(t('session.staleAttachment'))
    result += args.slice(offset, at)
    result += await bus.serializeReference(actx, ref, signal)
    offset = at + ref.length
  }
  return result + args.slice(offset)
}

function commandClaim(bus: CommandBus, command: AvailableCommand) {
  const { selected, commandRevision } = bus.get()
  if (!selected || !commandRevision) throw Error(stale())
  const { name } = command
  return {
    name: 'acp:' + name,
    token: prefix + name + ' ',
    hint: command.input?.hint,
    attachments: true,
    async submit(args: string, actx: unknown, attachments: Attachment[]) {
      const s = bus.get()
      if (
        s.offline ||
        s.selected?.id !== selected.id ||
        s.commandRevision !== commandRevision
      )
        throw Error(stale())
      if (s.pending) throw Error(t('session.wait'))
      await bus.request('command', {
        id: selected.id,
        commandRevision,
        name,
        args: await serializeArgs(bus, actx, args),
        attachments,
      })
      return { kind: 'success' }
    },
  }
}

export function commandSource(
  channel: (session: string) => CommandBus,
  iconForAgent: (registryId?: string | null) => FC<{ size: number }>,
) {
  return {
    trigger: '/',
    name: 'acp-command',
    order: 1,
    showGroupTitle: false,
    lexicon({ sessionId }: Scope) {
      return commands(channel(sessionId).get()).map((c) => 'acp:' + c.name)
    },
    subscribeLexicon({ sessionId }: Scope, listener: Listener) {
      return channel(sessionId).watchCommands(listener)
    },
    async candidates(
      { sessionId }: Scope,
      { position, query, signal }: Search,
    ) {
      if (position !== 'leading' || signal.aborted) return []
      const bus = channel(sessionId)
      // Catch announcements that arrived just after session/new without
      // polling the host on every character of the query.
      if (query === '' && bus.get().selected) await bus.refresh()
      if (signal.aborted) return []
      const s = bus.get()
      const all = commands(s)
      if (!all.length) return []
      const agent = s.agents.find((a) => a.id === s.selected?.agent)
      const q = query.toLowerCase().replace(/^acp:/, '')
      const score = (c: AvailableCommand) => {
        const name = c.name.toLowerCase()
        if (name === q) return 0
        if (name.startsWith(q)) return 1
        if (name.includes(q)) return 2
        return c.description.toLowerCase().includes(q) ? 3 : 4
      }
      return all
        .filter((c) => score(c) < 4)
        .sort((a, b) => score(a) - score(b))
        .map((c) => ({
          name: '/' + c.name,
          description: c.description,
          hint: c.input?.hint,
          section: t('session.commandSection', { name: agent?.name || 'ACP' }),
          icon: iconForAgent(agent?.registryId),
          value: s.commandRevision,
        }))
    },
    onPick({ session, candidate }: SelectionEvent) {
      const bus = channel(session.sessionId)
      const s = bus.get()
      const c = commands(s).find((c) => '/' + c.name === candidate.name)
      if (!c || candidate.value !== s.commandRevision) {
        bus.update({ error: stale })
        return
      }
      return { claim: commandClaim(bus, c) }
    },
    // Leave unprefixed text to DSH's own command and normal prompt paths.
    // Only an explicit Agent menu pick or /acp:name bypasses local commands.
    matchSpace({ sessionId }: Scope, token: string) {
      const bus = channel(sessionId)
      const c = find(bus.get(), token)
      if (c) return { claim: commandClaim(bus, c) }
    },
    async matchClaim({ sessionId }: Scope, token: string, signal: AbortSignal) {
      if (!token.startsWith(prefix)) return
      const bus = channel(sessionId)
      if (!bus.get().commandRevision) await bus.refresh()
      signal.throwIfAborted()
      const c = find(bus.get(), token)
      if (c) return commandClaim(bus, c)
    },
    async matchEnter({ sessionId }: Scope, line: string, signal: AbortSignal) {
      if (!line.startsWith(prefix)) return
      const bus = channel(sessionId)
      const token = line.split(/\s/, 1)[0]
      let c = find(bus.get(), token)
      if (!c) {
        await bus.refresh()
        signal.throwIfAborted()
        c = find(bus.get(), token)
      }
      if (!c) throw Error(t('session.unknownCommand'))
      return { claim: commandClaim(bus, c) }
    },
  }
}
