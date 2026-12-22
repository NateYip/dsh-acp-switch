import { channel } from './api/channel.js'
import type { Channel, UiContext, Props, TailProps } from './types.js'
import type { Rpc } from '../shared/contracts.js'
import { useData, useTurnEvents } from './hooks/use-session.js'
import React, { useLayoutEffect, useState } from 'react'
import {
  Button,
  Menu,
  Modal,
  StateDot,
  IconAgentsOutlineRegular as Agents,
  IconChevronDownOutlineRegular as Down,
  IconPlusOutlineRegular as Plus,
  IconSettingsOutlineRegular as Settings,
  IconCloseOutlineRegular as Close,
  IconPaperclipOutlineRegular as Paperclip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Browse, Manual } from './components/browse.js'
import { Manage } from './components/settings.js'
import { AgentIcon } from './components/icon.js'
import { Picker, registerSources } from './components/references.js'
import { Activity, Question } from './components/messages.js'
import { attachModels } from './adapters/model-directory.js'
import css from './style.css'

export const inject = [
  'slots',
  'connection',
  'sessions',
  'conversation',
  'inputTriggers',
  'sidebarRight',
  'modelDirectories',
]

function Tail({ bus, turn, openFile }: TailProps) {
  const closed = !!turn.end
  const events = useTurnEvents(bus, turn.turn, closed)
  return events.length ? (
    <div className="acp-ui">
      <Activity events={events} bus={bus} live={!closed} openFile={openFile} />
    </div>
  ) : null
}
export function apply(ctx: UiContext) {
  const rpc: Rpc = async (method, payload, signal) => {
    const result = await ctx.connection.rpc.call(
      '/acp-switch',
      method,
      JSON.parse(JSON.stringify(payload)),
      signal ?? new AbortController().signal,
    )
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const channels = new Map<string, Channel>()
  function inject(session: string) {
    if (!channels.has(session))
      channels.set(session, channel(ctx, session, rpc))
    return { bus: channels.get(session)! }
  }
  registerSources(ctx, (id) => inject(id).bus)
  const style = document.createElement('style')
  style.textContent = css
  ctx.effect(() => {
    document.head.append(style)
    return () => style.remove()
  }, 'ACP styles')
  for (const [name, Component, order] of [
    ['conversation.input.left', Selector, 12],
    ['conversation.input.dock', Dock, 12],
    ['conversation.chat.turnTail', Tail, 18],
  ] as const) {
    ctx.slots.inject(name, () =>
      ctx.slots.register(
        {
          name,
          id: 'acp-switch',
          order,
          inject:
            Component === Tail
              ? (session) => ({ ...inject(session), session })
              : inject,
        },
        Component,
      ),
    )
  }
}

function Selector({ bus }: { bus: Channel }) {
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
        error: '无法接入当前 DSH 的模型菜单，请在「管理 Agent」中切换模型。',
      })
    }
  }, [bus, useAgentModels])
  const connecting = s.pending && s.operation !== 'config'
  const current = s.agents.find((x) => x.id === selected)
  const items = [
    {
      id: 'native',
      label: 'DSH 原生',
      icon: <Agents size={16} />,
      disabled: s.busy,
    },
    ...s.agents.map((a) => ({
      id: a.id,
      label: a.name,
      icon: <AgentIcon registryId={a.registryId} name={a.name} size={16} />,
      disabled: s.busy,
    })),
    { id: 'line', type: 'separator' },
    ...(selected
      ? [
          {
            id: 'files',
            label: '添加文件或音频',
            icon: <Paperclip size={16} />,
          },
        ]
      : []),
    { id: 'browse', label: '添加 Agent', icon: <Plus size={16} /> },
    ...(s.agents.length
      ? [{ id: 'manage', label: '管理 Agent', icon: <Settings size={16} /> }]
      : []),
  ]
  return (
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
          variant="toolbar"
          size="sm"
          disabled={s.pending}
          aria-label={'切换 Agent · ' + (current?.name || 'DSH 原生')}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            toggle(!open)
            if (!open) void bus.refresh()
          }}
          title={current?.name || 'DSH 原生'}
        >
          {connecting ? (
            <StateDot state="ongoing" />
          ) : current ? (
            <AgentIcon registryId={current.registryId} name={current.name} />
          ) : (
            <Agents size={16} />
          )}
          <span>{connecting ? '连接中…' : current?.name || 'DSH 原生'}</span>
          <Down size={12} />
        </Button>
      }
      items={items}
      selectedId={selected || 'native'}
      onClose={() => toggle(false)}
      onSelect={(id) => {
        toggle(false)
        if (id === 'manage') bus.show(id, selected || s.agents[0]?.id)
        else if (id === 'browse' || id === 'files') bus.show(id)
        else if (id !== (selected || 'native') || (selected && !s.config))
          void bus.run('bind', { agent: id === 'native' ? '' : id })
      }}
    />
  )
}
function Approval({ s, bus }: Props) {
  const q = s.questions[0]
  const proposal = s.proposal
  const dismiss = () =>
    bus
      .request('dismiss', { proposal: proposal!.id })
      .then(bus.refresh, (e) => bus.update({ error: e.message }))
  if (!q && !s.error && (!proposal || s.manage)) return null
  return (
    <div className="acp-ui acp-approval">
      {s.error && (
        <div className="acp-line acp-error" role="alert">
          <span className="acp-grow">{s.error}</span>
          <Button
            size="sm"
            aria-label="关闭提示"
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
          respond={(answer) => bus.run('answer', { request: q.id, ...answer })}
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
              {proposal.name ? '添加或使用 ' + proposal.name : '选择 ACP Agent'}
            </strong>
            <small>来自本次对话的建议 · 尚未运行</small>
          </div>
          <Button size="sm" onClick={dismiss}>
            忽略
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              bus.show('browse', null, proposal)
              void dismiss()
            }}
          >
            查看配置
          </Button>
        </div>
      ) : null}
    </div>
  )
}
function Dock({ bus }: { bus: Channel }) {
  const s = useData(bus)
  if (!s.manage)
    return (
      <>
        <Approval s={s} bus={bus} />
        {s.activeTurn != null && s.turns?.includes(s.activeTurn) && (
          <div className="acp-live">
            <Tail
              key={s.activeTurn}
              bus={bus}
              session={s.session}
              turn={{ turn: s.activeTurn }}
            />
          </div>
        )}
      </>
    )
  const names = {
    browse: '添加 Agent',
    manage: '管理 Agent',
    manual: '手动添加',
    edit: '编辑 Agent',
    files: '添加文件或音频',
  }
  return (
    <Modal
      open
      title={s.page ? names[s.page] : '管理 Agent'}
      onClose={bus.close}
      closeLabel="关闭"
      className="acp-modal acp-ui"
      contentClassName="acp-modal-content"
    >
      <Approval s={s} bus={bus} />
      <div className="acp-body" key={s.page}>
        {s.page === 'browse' ? (
          <Browse bus={bus} s={s} />
        ) : s.page === 'files' ? (
          <Picker bus={bus} s={s} />
        ) : s.page === 'manage' ? (
          <Manage bus={bus} s={s} />
        ) : (
          <Manual bus={bus} s={s} />
        )}
      </div>
    </Modal>
  )
}
