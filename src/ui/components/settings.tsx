import React, { useState } from 'react'
import {
  Button,
  Input,
  StateDot,
  Switch,
  Menu,
  Tag,
  writeClipboard,
  IconPlusOutlineRegular as Plus,
  IconChevronDownOutlineRegular as Down,
  IconChevronLeftOutlineRegular as Back,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formatCommand } from '../../shared/command.js'
import { choices, modelControls } from '../../shared/model-options.js'
import { Activity } from './messages.js'
import { AgentIcon } from './icon.js'

import type { Props } from '../types.js'
import type { StoredEvent, Chat, Config } from '../../shared/events.js'
import type { Agent } from '../../shared/schemas.js'
import type { Params } from '../../shared/contracts.js'
import type { SessionInfo } from '@agentclientprotocol/sdk'
type Bind = Omit<Params<'bind'>, 'session'>
function Choice({
  label,
  value,
  items,
  onChange,
  disabled,
}: {
  label: string
  value: string
  items: { id: string; label: string; icon?: React.ReactNode }[]
  onChange: (id: string) => void
  disabled?: boolean
}) {
  const [open, set] = useState(false)
  return (
    <Menu
      open={open}
      portal
      autoFocus
      compact
      align="start"
      maxVisibleRows={7}
      items={items}
      selectedId={value}
      onClose={() => set(false)}
      onSelect={(id) => {
        set(false)
        onChange(id)
      }}
      anchor={
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => set(!open)}
        >
          <span className="acp-cut">
            {items.find((x) => x.id === value)?.label || label}
          </span>
          <Down size={12} />
        </Button>
      }
    />
  )
}
function Options({
  session,
  action,
  disabled,
  modelFallback,
}: {
  session?: Config | null
  action: (p: Pick<Params<'config'>, 'configId' | 'value' | 'modeId'>) => void
  disabled?: boolean
  modelFallback?: boolean
}) {
  const options = session?.configOptions ?? []
  const { model, effort } = modelControls(modelFallback ? [] : options)
  const m = options.some((o) => o.category === 'mode') ? null : session?.modes
  return (
    <>
      {m && (
        <div className="acp-line">
          <span className="acp-grow">模式</span>
          <Choice
            label="模式"
            disabled={disabled}
            value={m.currentModeId}
            items={m.availableModes.map((x) => ({ id: x.id, label: x.name }))}
            onChange={(modeId) => action({ modeId })}
          />
        </div>
      )}
      {options.map((o) => {
        if (
          o === model ||
          o === effort ||
          !['boolean', 'select'].includes(o.type)
        )
          return null
        const set = (value: string | boolean) =>
          action({ configId: o.id, value })
        return (
          <div
            className="acp-line"
            key={o.id}
            title={o.description ?? undefined}
          >
            <span className="acp-grow">{o.name}</span>
            {o.type === 'boolean' ? (
              <Switch
                label={o.name}
                disabled={disabled}
                checked={o.currentValue}
                onChange={set}
              />
            ) : (
              <Choice
                label={o.name}
                value={o.currentValue}
                disabled={disabled}
                onChange={set}
                items={choices(o).map((x) => ({
                  id: String(x.value),
                  label: x.name,
                }))}
              />
            )}
          </div>
        )
      })}
    </>
  )
}

function Auth({ a, bus, s }: Props & { a: Agent }) {
  const methods = s.info?.authMethods?.filter((m) => !('type' in m)) || []
  const status: Record<string, string> = {
    authenticated: '已登录',
    unauthenticated: '需要登录',
    not_required: '无需登录',
  }
  return (
    <details
      className="acp-group"
      open={
        (!!s.error && !!methods.length) || s.auth?.state === 'unauthenticated'
      }
    >
      <summary>登录与钥匙串</summary>
      {s.auth && (
        <small>
          {status[s.auth.state] || '登录状态未知'}{' '}
          {s.auth.accounts
            ?.filter((a) => a.active)
            .map((a) => a.label)
            .join(' · ')}
        </small>
      )}
      {methods.map((m) => (
        <div key={m.id} className="acp-line">
          <div className="acp-grow">
            {m.name}
            <small>{m.description}</small>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={s.pending}
            onClick={() =>
              bus.run('login', { methodId: m.id }, () =>
                bus.update({ message: '已完成登录，请选择使用此 Agent' }),
              )
            }
          >
            登录
          </Button>
        </div>
      ))}
      {s.info?.agentCapabilities?.auth?.logout && (
        <Button
          size="sm"
          disabled={s.pending || s.busy}
          onClick={() =>
            bus.run('logout', {}, () => bus.update({ message: '已退出登录' }))
          }
        >
          退出登录
        </Button>
      )}
      <small>凭据只存入系统钥匙串。保存后重新连接生效。</small>
      {a.secrets.map((n) => (
        <div key={n} className="acp-line">
          <span className="acp-grow">{n}</span>
          <Button
            size="sm"
            disabled={s.pending}
            onClick={() =>
              confirm('删除钥匙串变量 ' + n + '？') &&
              bus.run('secret', { name: n })
            }
          >
            移除
          </Button>
        </div>
      ))}
      <form
        className="acp-stack"
        onSubmit={(e) => {
          e.preventDefault()
          const f = e.currentTarget
          bus.run(
            'secret',
            {
              name: String(new FormData(f).get('variable') ?? '').trim(),
              value: String(new FormData(f).get('credential') ?? ''),
            },
            () => f.reset(),
          )
          ;(f.elements.namedItem('credential') as HTMLInputElement).value = ''
        }}
      >
        <Input
          required
          name="variable"
          placeholder="变量名，例如 API_KEY"
          autoComplete="off"
        />
        <Input
          required
          name="credential"
          placeholder="变量值"
          type="password"
          autoComplete="new-password"
        />
        <Button variant="outline" type="submit" disabled={s.pending || s.busy}>
          保存到钥匙串并断开
        </Button>
      </form>
    </details>
  )
}

function History({
  s,
  bus,
  a,
  current,
  bind,
  disabled,
}: Props & {
  a: Agent
  current?: Chat | null
  bind: (extra: Bind) => void
  disabled?: boolean
}) {
  const [remote, list] = useState<{
      sessions: SessionInfo[]
      next?: string | null
    } | null>(null),
    [record, view] = useState<{
      chat: Chat
      events: StoredEvent[]
      next: number | null
    } | null>(null)
  const caps = s.info?.agentCapabilities,
    sc = caps?.sessionCapabilities
  const page = (cursor?: string | null) =>
    bus.run('list', { cursor }, (r) =>
      list({
        sessions: [
          ...(cursor != null && remote ? remote.sessions : []),
          ...r.sessions,
        ],
        next: r.nextCursor,
      }),
    )
  const read = (chat: Chat, after = 0) =>
    bus.run('history', { id: chat.id, after }, (data) =>
      view({
        chat,
        events: [...(after && record ? record.events : []), ...data],
        next: data.length === 500 ? data.at(-1)!.seq : null,
      }),
    )
  const del = (params: Params<'delete'>) =>
    confirm('删除远端会话和本地 ACP 记录？DSH 原生记录保留。') &&
    bus.run('delete', params, () => list(null))
  if (record)
    return (
      <section className="acp-group">
        <div className="acp-line">
          <Button size="sm" onClick={() => view(null)}>
            <Back size={13} />
            会话
          </Button>
          <strong className="acp-cut">
            {record.chat.title || record.chat.sid}
          </strong>
        </div>
        <Activity events={record.events} bus={bus} history />
        {!record.events.length && (
          <small>暂无记录。仅恢复远端上下文时不会回放历史。</small>
        )}
        {record.next && (
          <Button
            disabled={s.pending}
            onClick={() => read(record.chat, record.next!)}
          >
            加载更多
          </Button>
        )}
      </section>
    )
  return (
    <section className="acp-group">
      <div className="acp-line">
        <strong className="acp-grow">ACP 会话</strong>
        {sc?.list && (
          <Button
            size="sm"
            disabled={s.pending}
            onClick={() => (remote ? list(null) : page())}
          >
            {remote ? '返回本地' : '远端历史'}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => bind({ fresh: true })}
        >
          新建会话
        </Button>
      </div>
      {remote ? (
        <>
          {!remote.sessions.length && <small>没有远端会话</small>}
          {remote.sessions.map((x) => {
            const blocked = disabled || x.cwd !== s.cwd
            return (
              <div className="acp-line" key={x.sessionId}>
                <span className="acp-grow" title={x.sessionId}>
                  {x.title || x.sessionId}
                  <small>
                    {x.updatedAt && new Date(x.updatedAt).toLocaleString()}{' '}
                    {x.cwd !== s.cwd ? x.cwd : ''}{' '}
                    {x.additionalDirectories?.join(' · ')}
                  </small>
                </span>
                {caps?.loadSession && (
                  <Button
                    size="sm"
                    disabled={blocked}
                    onClick={() => bind({ mode: 'load', sid: x.sessionId })}
                  >
                    加载
                  </Button>
                )}
                {sc?.resume && (
                  <Button
                    size="sm"
                    disabled={blocked}
                    onClick={() => bind({ mode: 'resume', sid: x.sessionId })}
                  >
                    恢复
                  </Button>
                )}
                {sc?.delete && (
                  <Button
                    size="sm"
                    disabled={blocked}
                    onClick={() => del({ sid: x.sessionId })}
                  >
                    删除
                  </Button>
                )}
              </div>
            )
          })}
          {remote.next != null && (
            <Button disabled={s.pending} onClick={() => page(remote.next)}>
              加载更多
            </Button>
          )}
        </>
      ) : (
        <>
          {!s.chats?.length && <small>此工作区还没有 {a.name} 的会话。</small>}
          {s.chats?.map((c) => (
            <div key={c.id} className="acp-line">
              <button
                className="acp-history acp-grow"
                title={'查看记录 · ' + c.sid}
                onClick={() => read(c)}
              >
                <span className="acp-cut">{c.title || c.sid}</span>
                <small>
                  {new Date(
                    JSON.parse(c.meta).updatedAt || c.updated,
                  ).toLocaleString()}
                </small>
              </button>
              {c.id === current?.id && s.active ? (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => bus.run('close', { id: c.id })}
                >
                  关闭
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => bind({ chat: c.id })}
                >
                  恢复
                </Button>
              )}
              <Button
                size="sm"
                disabled={disabled}
                onClick={() =>
                  confirm('移除本地 ACP 记录？远端和 DSH 原生记录保留。') &&
                  bus.run('forget', { id: c.id })
                }
              >
                移除
              </Button>
              {sc?.delete && (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => del({ id: c.id })}
                >
                  删除
                </Button>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  )
}

export function Manage({ s, bus }: Props) {
  const a = s.agents.find(
    (x): x is Agent =>
      x.id === s.managed && x.command != null && Array.isArray(x.secrets),
  )
  if (!a?.command)
    return (
      <div className="acp-empty">
        <StateDot state="ongoing" /> 正在读取配置…
      </div>
    )
  const current = s.selected?.agent === a.id ? s.selected : null
  const disabled = s.pending || s.busy
  const caps = s.info?.agentCapabilities
  const bind = (extra: Bind) =>
    bus.run('bind', { agent: a.id, ...extra }, bus.close)
  return (
    <div className="acp-stack" key={a.id}>
      <div className="acp-line">
        <Choice
          disabled={s.pending}
          label="选择 Agent"
          value={a.id}
          items={s.agents.map((x) => ({
            id: x.id,
            label: x.name,
            icon: <AgentIcon registryId={x.registryId} name={x.name} />,
          }))}
          onChange={(id) => bus.show('manage', id)}
        />
        {current && <Tag tone="success">当前会话</Tag>}
        <div className="acp-grow" />
        <Button
          size="sm"
          disabled={s.pending}
          onClick={() => bus.show('browse')}
        >
          <Plus size={14} />
          添加 Agent
        </Button>
      </div>
      <div className="acp-tint">
        <div className="acp-line">
          <StateDot state={s.pending ? 'ongoing' : s.info ? 'done' : 'idle'} />
          <strong className="acp-grow">
            {s.pending
              ? '处理中…'
              : s.info
                ? '已连接 · ' +
                  (s.info.agentInfo?.name || a.name) +
                  ' · ACP v' +
                  s.info.protocolVersion
                : '未连接'}
          </strong>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => bus.show('edit', a.id)}
          >
            编辑
          </Button>
        </div>
        <code>{formatCommand(a)}</code>
        <small>{s.cwd}</small>
      </div>
      {(s.message || s.notice) && (
        <small role="status">{s.message || s.notice}</small>
      )}
      <div className="acp-actions">
        <Button
          disabled={disabled}
          onClick={() => bus.run(s.info ? 'disconnect' : 'connect', {})}
        >
          {s.info ? '断开连接' : '测试连接'}
        </Button>
        {current && (
          <Button disabled={disabled} onClick={() => bind({ agent: '' })}>
            切回原生
          </Button>
        )}
        <Button variant="primary" disabled={disabled} onClick={() => bind({})}>
          {current ? '继续当前会话' : '使用此 Agent'}
        </Button>
      </div>
      {current && s.active && s.config && (
        <Options
          disabled={disabled}
          modelFallback={s.modelFallback}
          session={s.config}
          action={(p) =>
            bus.run('config', {
              ...p,
              id: current.id,
              revision: s.config!.revision,
            })
          }
        />
      )}
      {current && (
        <div className="acp-line">
          <span className="acp-grow">跟随工具打开工作区文件</span>
          <Switch
            label="跟随工具"
            checked={!!s.follow}
            onChange={(follow) => bus.update({ follow })}
          />
        </div>
      )}
      <Auth a={a} s={s} bus={bus} />
      <History
        s={s}
        bus={bus}
        a={a}
        current={current}
        bind={bind}
        disabled={disabled}
      />
      <details className="acp-group">
        <summary>连接详情</summary>
        {caps && <pre>{JSON.stringify(caps, null, 2)}</pre>}
        <div className="acp-line">
          <small className="acp-grow">本地网关 · {s.gateway}</small>
          {s.gatewayMode === 'local' && (
            <Button
              size="sm"
              disabled={s.pending}
              onClick={() =>
                bus.run('gateway', { action: 'copy' }, async (token) =>
                  bus.update({
                    message:
                      token && (await writeClipboard(token))
                        ? '已复制网关令牌'
                        : '复制失败',
                  }),
                )
              }
            >
              复制令牌
            </Button>
          )}
          {s.gatewayMode !== 'environment' && (
            <Switch
              label="本次启用本地网关"
              checked={s.gatewayMode === 'local'}
              disabled={s.pending}
              onChange={(on) =>
                bus.run('gateway', { action: on ? 'start' : 'stop' })
              }
            />
          )}
        </div>
        <small>
          {s.gatewayMode === 'environment'
            ? '由启动环境变量管理'
            : '仅本次运行有效。持有令牌的本机程序可向已绑定的工作区发送任务。'}
        </small>
        <Button
          size="sm"
          className="acp-error"
          disabled={disabled}
          onClick={() =>
            confirm('移除 Agent 配置与钥匙串变量？') &&
            bus.run('removeAgent', {}, bus.close)
          }
        >
          移除 Agent
        </Button>
      </details>
    </div>
  )
}
