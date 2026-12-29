import { channel, localizedMessage, rpcError } from './api/channel.js'
import { createUpdates, type Updates } from './api/updates.js'
import { display, installLocale, namespace, t } from './locales/index.js'
import type {
  Channel,
  ChatNodeProps,
  ComposerProps,
  Listener,
  Props,
  TurnTailProps,
  UiContext,
} from './types.js'
import type { Rpc } from '../shared/contracts.js'
import type { LiveFrame } from '../shared/events.js'
import {
  busyLabel,
  connectionLabel,
  useData,
  useTurnEvents,
} from './hooks/use-session.js'
import React, {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  Button,
  Menu,
  type MenuEntry,
  Modal,
  StateDot,
  IconAgentsOutlineRegular as Agents,
  IconChevronDownOutlineRegular as Down,
  IconPlusOutlineRegular as Plus,
  IconRefreshOutlineRegular as Refresh,
  IconSettingsOutlineRegular as Settings,
  IconCloseOutlineRegular as Close,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Browse, Manual } from './components/browse.js'
import { Manage, ModePicker } from './components/settings.js'
import { AgentIcon } from './components/icon.js'
import { registerSources } from './components/references.js'
import { Activity, Question } from './components/messages.js'
import { TurnChangesTail } from './components/turn-changes.js'
import { SessionUpdates } from './components/session-updates.js'
import type { RenderApproval } from './adapters/approval.js'
import {
  ACP_ACTIVITY_KIND,
  acpActivityDefinition,
} from './adapters/chat-activity.js'
import {
  createApprovalPublisher,
  selectAcpQuestion,
} from './adapters/composer-approval.js'
import { attachModels } from './adapters/model-directory.js'
import { uiService } from './adapters/services.js'
import css from './style.css'
import globalCss from './global-agents.css'
import { PluginSettings } from './components/plugin-settings.js'

export const inject = ['slots', 'locale', 'connection']

function ChatActivity({ bus, node, openFile }: ChatNodeProps) {
  const { turn, closed } = node.data
  const events = useTurnEvents(bus, turn)
  return events.length ? (
    <div className="acp-ui acp-flow-activity">
      <Activity events={events} bus={bus} live={!closed} openFile={openFile} />
    </div>
  ) : null
}

function ComposerQuestion({ matched, renderFactorySlot }: ComposerProps) {
  const bus = matched.bus
  const s = useData(bus)
  const q = s.questions[0]
  if (!q || s.manage) return null
  return (
    <Question
      key={q.id}
      q={q}
      renderFactorySlot={renderFactorySlot}
      canAnswer={() => bus.get().questions.some((item) => item.id === q.id)}
      respond={async (answer, native) => {
        const result = await bus.run('answer', { request: q.id, ...answer })
        if (native && !result.ok) throw Error(result.error.message)
      }}
    />
  )
}

export function apply(ctx: UiContext) {
  const rpc: Rpc = async (method, payload, signal) => {
    const result = await ctx.connection.rpc.call(
      '/acp-switch',
      method,
      JSON.parse(JSON.stringify(payload)),
      signal ?? new AbortController().signal,
    )
    if (!result.ok) throw rpcError(result.error)
    return result.value
  }
  const channels = new Map<string, Channel>()
  let streamId: string | undefined
  let streamClosed = false
  let reconnectStream: (() => void) | undefined
  ctx.effect(() => {
    // HTTP/SSE routes must use document.baseURI so DSH Desktop proxies them
    // through dsh-app:// with its host cookie; __DSH_TRANSPORT__.streamBaseUrl
    // only carries WebSocket authentication.
    const url = new URL('api/acp-switch/stream', document.baseURI)
    function connect() {
      const source = new EventSource(url, { withCredentials: true })
      source.onmessage = ({ data }) => {
        const frame = JSON.parse(data) as LiveFrame
        if (frame.type === 'ready') {
          streamId = frame.streamId
          streamClosed = false
        }
        if ('session' in frame && frame.session)
          channels.get(frame.session)?.receiveFrame(frame)
        else for (const bus of channels.values()) bus.receiveFrame(frame)
      }
      source.onerror = () => {
        // EventSource retries transient failures itself. A rejected HTTP
        // response is terminal; retry it when DSH has a new connection.
        if (source.readyState !== EventSource.CLOSED) return
        streamClosed = true
        streamId = undefined
        for (const bus of channels.values()) bus.update({ streamClosed: true })
      }
      return source
    }
    let stream = connect()
    reconnectStream = () => {
      if (stream.readyState === EventSource.CLOSED) {
        streamClosed = false
        stream = connect()
      }
    }
    const generation = ctx.connection.generation
    const stop = generation?.subscribe(() => {
      if (
        generation.getSnapshot() !== undefined &&
        stream.readyState === EventSource.CLOSED
      )
        stream = connect()
    })
    return () => {
      reconnectStream = undefined
      stop?.()
      stream.close()
    }
  }, 'ACP live activity')
  const updates = createUpdates(rpc)
  ctx.effect(updates.start, 'ACP update status')
  ctx.effect(
    () =>
      installLocale(ctx.locale, () =>
        channels.forEach((bus) => bus.update({})),
      ),
    'ACP translations',
  )
  ctx.slots.inject('plugins.bundle.config', () =>
    ctx.slots.register(
      {
        name: 'plugins.bundle.config',
        key: 'dsh-acp-switch',
        locale: namespace,
      },
      () => <PluginSettings ctx={ctx} rpc={rpc} updates={updates} />,
    ),
  )
  const style = document.createElement('style')
  style.textContent = css + '\n' + globalCss
  ctx.effect(() => {
    document.head.append(style)
    return () => style.remove()
  }, 'ACP styles')
  // Settings stay usable when the conversation plugin is absent or reloading.
  ctx.inject(['sessions', 'conversation'], (scope) => {
    mountConversation(scope, updates, channels, (session) => {
      const bus = channel(scope, session, rpc, streamId, () =>
        reconnectStream?.(),
      )
      if (streamClosed) bus.update({ streamClosed })
      return bus
    })
  })
}

function mountConversation(
  ctx: UiContext,
  updates: Updates,
  channels: Map<string, Channel>,
  createChannel: (session: string) => Channel,
) {
  const cleanups: Listener[] = []
  const approvals = createApprovalPublisher(ctx)
  ctx.effect(() => {
    return () => {
      for (const stop of cleanups.splice(0)) stop()
      approvals.dispose()
      channels.clear()
    }
  }, 'ACP approvals')
  function inject(session: string) {
    if (!channels.has(session)) {
      const bus = createChannel(session)
      channels.set(session, bus)
      cleanups.push(approvals.track(session, bus))
    }
    return { bus: channels.get(session)! }
  }
  ctx.inject(['inputTriggers'], (scope) => {
    if (typeof scope.inputTriggers.registerSource === 'function')
      registerSources(scope, (id) => inject(id).bus)
  })
  const conversation = uiService(ctx, 'uiConversation')
  if (typeof conversation?.events?.register === 'function') {
    ctx.effect(
      () => conversation.events.register(acpActivityDefinition),
      'ACP chat activity node',
    )
    ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots.register<ChatNodeProps>(
        {
          name: 'conversation.chat.node',
          key: ACP_ACTIVITY_KIND,
          locale: namespace,
          inject: (session) => ({ ...inject(session), session }),
        },
        ChatActivity,
      ),
    )
    ctx.slots.inject('conversation.chat.turnTail', () =>
      ctx.slots.register<TurnTailProps>(
        {
          name: 'conversation.chat.turnTail',
          id: 'acp-switch',
          locale: namespace,
          inject: (session) => inject(session),
        },
        TurnChangesTail,
      ),
    )
  }
  if (approvals.available) {
    ctx.slots.inject('conversation.composer', () =>
      ctx.slots.register<ComposerProps>(
        {
          name: 'conversation.composer',
          id: 'acp-switch',
          priority: 2,
          locale: namespace,
          select: selectAcpQuestion,
        },
        ComposerQuestion,
      ),
    )
  }
  ctx.slots.inject('conversation.input.left', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.left',
        id: 'acp-switch',
        locale: namespace,
        order: 12,
        inject: (session) => ({ ...inject(session), updates }),
      },
      Selector,
    ),
  )
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'acp-switch',
        locale: namespace,
        order: 12,
        inject: (session) => ({
          ...inject(session),
          composerTakeover: approvals.available,
        }),
      },
      Dock,
    ),
  )
}

function Selector({ bus, updates }: { bus: Channel; updates: Updates }) {
  const available = useSyncExternalStore(updates.subscribe, () => !!updates.get().available)
  const s = useData(bus),
    [open, toggle] = useState(false)
  const selected = s.selected?.agent
  // The native model button stays live even while the composer is blocked.
  const useAgentModels =
    !!selected || s.operation === 'bind' || s.operation === 'adopt'
  useLayoutEffect(() => {
    if (!useAgentModels) return
    try {
      const detach = attachModels(bus.directory(), bus)
      if (bus.get().modelFallback) bus.update({ modelFallback: false })
      return detach
    } catch {
      bus.update({
        modelFallback: true,
        error: () => t('menu.modelFallback'),
      })
    }
  }, [bus, useAgentModels])
  const current = s.agents.find((x) => x.id === selected)
  const preferred = s.preferences?.defaultAgent
  const label = !s.pending
    ? current?.name || t('menu.native')
    : s.operation === 'reconnect'
      ? t('menu.reconnecting')
      : ['connect', 'bind', 'adopt'].includes(s.operation ?? '')
        ? t('menu.connecting')
        : t('settings.working')
  const dotState: 'done' | 'warning' | 'ongoing' | 'idle' =
    s.pending ||
    s.connectionState === 'connecting' ||
    (!!s.busyReason && s.busyReason !== 'queued')
      ? 'ongoing'
      : s.busyReason === 'queued' || s.streamClosed || s.offline
        ? 'warning'
        : s.connectionState === 'connected'
          ? 'done'
          : 'idle'
  const statusText = busyLabel(s) || connectionLabel(s)
  const pickerTitle = current
    ? t('menu.pickerTitle', { name: current.name, status: statusText })
    : busyLabel(s)
      ? t('menu.pickerTitle', { name: label, status: busyLabel(s) })
      : label
  const items: MenuEntry[] = [
    {
      id: 'native',
      label: t('menu.native'),
      icon: <Agents size={16} />,
      disabled: s.busy,
    },
    ...s.agents
      .toSorted(
        (a, b) => Number(b.id === preferred) - Number(a.id === preferred),
      )
      .map((a) => ({
        id: a.id,
        label:
          a.id === preferred ? t('plugin.preferred', { name: a.name }) : a.name,
        icon: <AgentIcon registryId={a.registryId} name={a.name} size={16} />,
        disabled: s.busy,
      })),
    { id: 'line', type: 'separator' },
    ...(s.busy
      ? [
          {
            id: 'reset',
            label: t('menu.reset'),
            icon: <Refresh size={16} />,
          },
        ]
      : []),
    { id: 'browse', label: t('menu.add'), icon: <Plus size={16} /> },
    ...(s.agents.length
      ? [
          {
            id: 'manage',
            label: t('plugin.session'),
            icon: <Agents size={16} />,
          },
        ]
      : []),
    ...(bus.openSettings
      ? [
          {
            id: 'plugin-settings',
            label: t('plugin.title'),
            icon: available ? (
              <span className="acp-update-dot" role="img" aria-label={t('updates.available')} title={t('updates.available')}>
                <Settings size={16} />
              </span>
            ) : <Settings size={16} />,
          },
        ]
      : []),
  ]
  return (
    <div className="acp-toolbar-group">
      <Menu
        open={open}
        portal
        compact
        side="top"
        align="start"
        autoFocus
        maxVisibleRows={9}
        anchor={
          <Button
            className="acp-picker"
            size="sm"
            disabled={s.pending}
            aria-label={s.pending ? label : t('menu.switch', { name: label })}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => {
              toggle(!open)
              if (!open) void bus.refresh()
            }}
            title={pickerTitle}
          >
            {current ? (
              <>
                <StateDot state={dotState} />
                <AgentIcon registryId={current.registryId} name={current.name} />
              </>
            ) : s.pending ? (
              <StateDot state="ongoing" />
            ) : s.busyReason === 'queued' ? (
              <>
                <StateDot state="warning" />
                <Agents size={16} />
              </>
            ) : (
              <Agents size={16} />
            )}
            <span className="acp-picker-label">{label}</span>
            <Down size={12} />
          </Button>
        }
        items={items}
        selectedId={selected || 'native'}
        onClose={() => toggle(false)}
        onSelect={(id) => {
          toggle(false)
          if (id === 'plugin-settings') bus.openSettings?.()
          else if (id === 'reset')
            void bus.run('reset', { disconnect: s.busyReason !== 'queued' })
          else if (id === 'manage')
            bus.show(
              id,
              selected ||
                s.agents.find((a) => a.id === preferred)?.id ||
                s.agents[0]?.id,
            )
          else if (id === 'browse') bus.show(id)
          else if (id !== (selected || 'native') || (selected && !s.config))
            void bus.run('bind', { agent: id === 'native' ? '' : id })
        }}
      />
      <ModePicker s={s} bus={bus} />
      {selected && (
        <Button
          className="acp-toolbar-icon"
          size="sm"
          disabled={s.pending || s.busy}
          aria-label={t('menu.reconnect')}
          title={t('menu.reconnect')}
          onClick={() => void bus.run('reconnect', {})}
        >
          <Refresh size={14} />
        </Button>
      )}
    </div>
  )
}
function Approval({
  s,
  bus,
  renderFactorySlot,
  showQuestion = true,
}: Props & { renderFactorySlot?: RenderApproval; showQuestion?: boolean }) {
  const q = showQuestion ? s.questions[0] : undefined
  const proposal = s.proposal
  useEffect(() => {
    if (!proposal) return
    const timer = setTimeout(
      () => {
        if (bus.get().proposal?.id === proposal.id)
          bus.update({ proposal: null })
      },
      Math.max(0, proposal.expires - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [bus, proposal])
  const unavailable = s.streamClosed && (s.selected || s.manage)
  const recovery = s.manage
    ? null
    : s.pending &&
        ['bind', 'connect', 'reconnect', 'adopt'].includes(s.operation ?? '')
      ? {
          dot: 'ongoing' as const,
          text:
            s.operation === 'reconnect'
              ? t('menu.reconnecting')
              : t('menu.busySwitching'),
          action: t('menu.cancelReset'),
          disconnect: true,
        }
      : s.busyReason === 'queued'
        ? {
            dot: 'warning' as const,
            text: t('menu.busyQueued', {
              count: Math.max(1, s.queuedCount ?? 1),
            }),
            action: t('menu.clearQueue'),
            disconnect: false,
          }
        : s.busyReason === 'cancelling'
          ? {
              dot: 'ongoing' as const,
              text: t('menu.busyCancelling'),
              action: t('menu.forceReset'),
              disconnect: true,
            }
          : (s.busyReason === 'turn' ||
                s.busyReason === 'configuring' ||
                s.busyReason === 'external') &&
              s.dshStatus === 'idle'
            ? {
                dot: 'warning' as const,
                text: busyLabel(s) || t('menu.busyTurn'),
                action: t('menu.forceReset'),
                disconnect: true,
              }
            : null
  const dismiss = () =>
    bus
      .request('dismiss', { proposal: proposal!.id })
      .then(bus.refresh, (e) =>
        bus.update({ error: () => localizedMessage(e) }),
      )
  if (
    !q &&
    !unavailable &&
    !recovery &&
    !s.error &&
    (!proposal || s.manage) &&
    !s.notices?.length &&
    !s.children?.length
  )
    return null
  return (
    <div className="acp-ui acp-approval">
      {unavailable && (
        <div className="acp-line acp-tint" role="alert">
          <StateDot state="warning" />
          <small className="acp-grow">{t('menu.streamUnavailable')}</small>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              bus.reconnectStream?.()
              void bus.refresh()
            }}
          >
            {t('menu.reconnectStream')}
          </Button>
        </div>
      )}
      {recovery && (
        <div className="acp-line acp-tint acp-status-strip" role="status">
          <StateDot state={recovery.dot} />
          <small className="acp-grow">{recovery.text}</small>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void bus.run('reset', { disconnect: recovery.disconnect })
            }
          >
            {recovery.action}
          </Button>
        </div>
      )}
      {s.error && (
        <div className="acp-line acp-error" role="alert">
          <span className="acp-grow">{display(s.error)}</span>
          <Button
            size="sm"
            aria-label={t('menu.dismissError')}
            onClick={() => bus.update({ error: null })}
          >
            <Close size={14} />
          </Button>
        </div>
      )}
      {q ? (
        <Question
          key={q.id}
          q={q}
          renderFactorySlot={renderFactorySlot}
          canAnswer={() => bus.get().questions.some((item) => item.id === q.id)}
          respond={async (answer, native) => {
            const result = await bus.run('answer', { request: q.id, ...answer })
            if (native && !result.ok) throw Error(result.error.message)
          }}
        />
      ) : proposal && !s.manage ? (
        <div className="acp-line acp-proposal">
          <AgentIcon
            registryId={proposal.registryId}
            name={proposal.name}
            size={18}
          />
          <div className="acp-grow">
            <strong>
              {proposal.name
                ? t('menu.propose', { name: proposal.name })
                : t('menu.choose')}
            </strong>
            <small>{t('menu.suggestion')}</small>
          </div>
          <Button size="sm" onClick={dismiss}>
            {t('menu.ignore')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              bus.show('browse', null, proposal)
              void dismiss()
            }}
          >
            {t('menu.review')}
          </Button>
        </div>
      ) : null}
      {s.selected && <SessionUpdates key={s.selected.id} s={s} bus={bus} />}
    </div>
  )
}
function Dock({
  bus,
  renderFactorySlot,
  composerTakeover = false,
}: {
  bus: Channel
  renderFactorySlot?: RenderApproval
  composerTakeover?: boolean
}) {
  const s = useData(bus)
  if (!s.manage)
    return (
      <Approval
        s={s}
        bus={bus}
        renderFactorySlot={renderFactorySlot}
        showQuestion={!composerTakeover}
      />
    )
  const names = {
    browse: t('menu.add'),
    manage: t('menu.manage'),
    manual: t('menu.manual'),
    edit: t('menu.edit'),
  }
  return (
    <Modal
      open
      title={s.page ? names[s.page] : names.manage}
      onClose={bus.close}
      closeLabel={t('menu.close')}
      className="acp-modal acp-ui"
      contentClassName="acp-modal-content"
    >
      <Approval s={s} bus={bus} renderFactorySlot={renderFactorySlot} />
      <div className="acp-body" key={s.page}>
        {s.page === 'browse' ? (
          <Browse bus={bus} s={s} />
        ) : s.page === 'manage' ? (
          <Manage bus={bus} s={s} />
        ) : (
          <Manual bus={bus} s={s} />
        )}
      </div>
    </Modal>
  )
}
