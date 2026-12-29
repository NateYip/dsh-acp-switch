import React, { useState } from 'react'
import { display, language, t } from '../locales/index.js'
import {
  Button,
  Checkbox,
  Input,
  SegmentedControl,
  StateDot,
  Switch,
  Menu,
  Tag,
  IconPlusOutlineRegular as Plus,
  IconChevronDownOutlineRegular as Down,
  IconChevronLeftOutlineRegular as Back,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formatCommand } from '../../shared/command.js'
import {
  choices,
  initialValues,
  modeControl,
  modelControls,
} from '../../shared/model-options.js'
import { Activity } from './messages.js'
import { LoginAction } from './login-terminal.js'
import { AgentIcon } from './icon.js'
import { busyLabel, followsFiles } from '../hooks/use-session.js'

import type { Props } from '../types.js'
import {
  chatPageSize,
  type StoredEvent,
  type Chat,
  type Config,
} from '../../shared/events.js'
import type { Agent } from '../../shared/schemas.js'
import type { Params } from '../../shared/contracts.js'
import type { SessionInfo, SessionConfigOption } from '@agentclientprotocol/sdk'
type Bind = Omit<Params<'bind'>, 'session'>
function Choice({
  label,
  value,
  items,
  onChange,
  disabled,
  toolbar = false,
}: {
  label: string
  value: string
  items: { id: string; label: string; icon?: React.ReactNode }[]
  onChange: (id: string) => void
  disabled?: boolean
  toolbar?: boolean
}) {
  const [open, set] = useState(false)
  const selected = items.find((x) => x.id === value)?.label || label
  const title = toolbar ? `${label} · ${selected}` : undefined
  return (
    <Menu
      open={open}
      portal
      autoFocus
      compact
      side={toolbar ? 'top' : undefined}
      align="start"
      maxVisibleRows={7}
      items={items}
      selectedId={value}
      onClose={() => set(false)}
      onSelect={(id) => {
        set(false)
        if (!disabled) onChange(id)
      }}
      anchor={
        <Button
          className={toolbar ? 'acp-picker acp-mode-picker' : undefined}
          variant={toolbar ? 'ghost' : 'outline'}
          size="sm"
          disabled={disabled}
          title={title}
          aria-label={title ?? label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => set(!open)}
        >
          <span className="acp-cut">{selected}</span>
          <Down size={12} />
        </Button>
      }
    />
  )
}

export function ModePicker({ s, bus }: Props) {
  const { selected, config } = s
  if (!selected || !config) return null
  const mode = modeControl(config, t)
  if (!mode) return null
  return (
    <Choice
      key={config.revision}
      toolbar
      label={mode.option?.name || t('settings.mode')}
      value={mode.value}
      items={mode.items}
      disabled={s.pending || s.busy || s.offline || !s.active}
      onChange={(id) => {
        if (id !== mode.value)
          void bus.run('config', {
            id: selected.id,
            revision: config.revision,
            ...mode.change(id),
          })
      }}
    />
  )
}

function Options({
  session,
  action,
  disabled,
  modelFallback,
  edits,
}: {
  session?: Partial<Config> | null
  action: (p: Pick<Params<'config'>, 'configId' | 'value'>) => void
  disabled?: boolean
  modelFallback?: boolean
  edits?: ReadonlyMap<string, string | boolean>
}) {
  const options = session?.configOptions ?? []
  const { model, effort } = modelControls(modelFallback || edits ? [] : options)
  const mode = edits ? undefined : modeControl(session, t)?.option
  return (
    <>
      {options.map((o) => {
        if (
          o === mode ||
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
            {!(o.type === 'boolean' && edits) && (
              <span className="acp-grow">{o.name}</span>
            )}
            {o.type === 'boolean' && edits ? (
              <Checkbox
                label={o.name}
                disabled={disabled}
                checked={Boolean(edits.get(o.id) ?? o.currentValue)}
                onChange={set}
              />
            ) : o.type === 'boolean' ? (
              <Switch
                label={o.name}
                disabled={disabled}
                checked={o.currentValue}
                onChange={set}
              />
            ) : (
              <Choice
                label={o.name}
                value={String(edits?.get(o.id) ?? o.currentValue)}
                disabled={disabled}
                onChange={set}
                items={choices(o, t).map((x) => ({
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
  const methods = s.info?.authMethods ?? []
  const status: Record<string, string> = {
    authenticated: t('settings.signedIn'),
    unauthenticated: t('settings.signInRequired'),
    not_required: t('settings.noSignIn'),
  }
  return (
    <details
      className="acp-group"
      open={
        (!!s.error && !!methods.length) || s.auth?.state === 'unauthenticated'
      }
    >
      <summary>{t('settings.auth')}</summary>
      {s.auth && (
        <div className="acp-stack">
          <small>{status[s.auth.state] || t('settings.unknownAuth')}</small>
          {s.auth.accounts?.map((account, i) => {
            const detail = [
              account.label,
              account.name,
              account.email,
              account.organization,
              account.description,
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <small key={account.label || i}>
                {account.active ? '* ' : ''}
                {detail}
              </small>
            )
          })}
        </div>
      )}
      {methods.map((m) =>
        'type' in m && m.type === 'terminal' ? (
          <LoginAction key={m.id} s={s} a={a} bus={bus} method={m} />
        ) : (
          <div key={m.id} className="acp-line">
            <div className="acp-grow">
              {m.name}
              <small>{m.description}</small>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={s.pending}
              onClick={() => bus.run('login', { methodId: m.id })}
            >
              {t('settings.login')}
            </Button>
          </div>
        ),
      )}
      {s.info?.agentCapabilities?.auth?.logout && (
        <Button
          size="sm"
          disabled={s.pending || s.busy}
          onClick={() =>
            bus.run('logout', {}, () =>
              bus.update({ message: () => t('settings.logoutSuccess') }),
            )
          }
        >
          {t('settings.logout')}
        </Button>
      )}
      <small>
        {t('settings.credentials')} {t('agents.disconnect')}
      </small>
      {a.secrets.map((n) => (
        <div key={n} className="acp-line">
          <span className="acp-grow">{n}</span>
          <Button
            size="sm"
            disabled={s.pending}
            onClick={() =>
              confirm(t('settings.removeSecret', { name: n })) &&
              bus.run('secret', { name: n })
            }
          >
            {t('settings.remove')}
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
          placeholder={t('settings.variable')}
          autoComplete="off"
        />
        <Input
          required
          name="credential"
          placeholder={t('settings.value')}
          type="password"
          autoComplete="new-password"
        />
        <Button variant="outline" type="submit" disabled={s.pending || s.busy}>
          {t('settings.saveKeychain')}
        </Button>
      </form>
    </details>
  )
}

function SessionListItem({
  sid,
  title,
  updatedAt,
  directories,
  onView,
  children,
}: {
  sid: string
  title: string
  updatedAt?: string | number | null
  directories?: string[]
  onView?: () => void
  children: React.ReactNode
}) {
  const detail = [
    updatedAt != null && new Date(updatedAt).toLocaleString(language()),
    ...(directories ?? []),
  ]
    .filter(Boolean)
    .join(' · ')
  const summary = (
    <>
      <span className="acp-cut" title={title}>
        {title}
      </span>
      {detail && (
        <small className="acp-cut" title={detail}>
          {detail}
        </small>
      )}
    </>
  )
  return (
    <div className="acp-line acp-session-row">
      {onView ? (
        <button
          type="button"
          className="acp-history acp-session-summary"
          title={t('settings.viewHistory', { id: sid })}
          onClick={onView}
        >
          {summary}
        </button>
      ) : (
        <div className="acp-session-summary" title={sid}>
          {summary}
        </div>
      )}
      <div className="acp-actions">{children}</div>
    </div>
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
  const tabsId = React.useId()
  const [agentPage, list] = useState<{
      sessions: SessionInfo[]
      visible: number
      next?: string | null
    } | null>(null),
    [record, view] = useState<{
      chat: Chat
      events: StoredEvent[]
      next: number | null
    } | null>(null)
  const caps = s.info?.agentCapabilities,
    sc = caps?.sessionCapabilities
  const remote = sc?.list ? agentPage : null
  const [preview, setPreview] = useState(false)
  const [setup, setSetup] = useState<{
    target: Bind
    options: SessionConfigOption[]
    label: string
  } | null>(null)
  const [edits, setEdits] = useState(new Map<string, string | boolean>())
  const start = (target: Bind, label: string) => {
    if (
      !preview ||
      !sc?.options ||
      (!target.fresh && !caps?.loadSession && !sc.resume) ||
      (s.active &&
        current &&
        (target.chat === current.id || target.sid === current.sid))
    )
      return bind(target)
    return bus.run(
      'options',
      { id: target.chat, sid: target.sid },
      (result) => {
        const options = (result.configOptions ?? []).filter(
          (o) => o.type === 'select' || o.type === 'boolean',
        )
        setEdits(new Map())
        setSetup({ target, label, options })
      },
    )
  }
  const [editing, edit] = useState<{ sid: string; title: string } | null>(null)
  const rename = (sid: string, title?: string | null, blocked = false) =>
    sc?.title && (
      <Button
        size="sm"
        disabled={blocked || s.pending}
        onClick={() => edit({ sid, title: title ?? '' })}
      >
        {t('settings.rename')}
      </Button>
    )
  const page = () => {
    // An agent may deliver many more rows than fit in the dialog in one page.
    if (remote && remote.visible < remote.sessions.length) {
      list({ ...remote, visible: remote.visible + chatPageSize })
      return
    }
    const previous = remote?.sessions ?? []
    return bus.run('list', { cursor: remote?.next }, (r) =>
      list({
        sessions: [...previous, ...r.sessions],
        visible: previous.length + chatPageSize,
        next: r.nextCursor,
      }),
    )
  }
  const read = (chat: Chat, after = 0) =>
    bus.run('history', { id: chat.id, after }, (data) =>
      view({
        chat,
        events: [...(after && record ? record.events : []), ...data],
        next: data.length === 500 ? data.at(-1)!.seq : null,
      }),
    )
  const del = (params: Params<'delete'>) =>
    confirm(t('settings.deleteConfirm', { name: a.name })) &&
    bus.run('delete', params, () => list(null))
  if (setup && sc?.options)
    return (
      <section className="acp-group">
        <strong>{setup.label}</strong>
        <small>
          {t(
            setup.options.length
              ? 'settings.initialHint'
              : 'settings.noOptions',
          )}
        </small>
        <Options
          disabled={disabled}
          session={{ configOptions: setup.options }}
          edits={edits}
          action={({ configId, value }) => {
            if (configId && value !== undefined)
              setEdits((prev) => new Map(prev).set(configId, value))
          }}
        />
        <div className="acp-actions">
          <Button disabled={s.pending} onClick={() => setSetup(null)}>
            {t('settings.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={disabled}
            onClick={async () => {
              const configOptions = initialValues(setup.options, edits)
              const result = await bus.run('bind', {
                agent: a.id,
                ...setup.target,
                configOptions,
              })
              if (!result.ok) return
              setSetup(null)
              const actual = bus.get().config?.configOptions
              if (
                configOptions.some(
                  ({ configId, value }) =>
                    !actual?.some(
                      (o) => o.id === configId && o.currentValue === value,
                    ),
                )
              )
                bus.update({ message: () => t('settings.initialChanged') })
              else bus.close()
            }}
          >
            {t(
              setup.target.fresh
                ? 'settings.newSession'
                : setup.target.mode === 'load'
                  ? 'settings.load'
                  : 'settings.resume',
            )}
          </Button>
        </div>
      </section>
    )
  if (record)
    return (
      <section className="acp-group">
        <div className="acp-line">
          <Button size="sm" onClick={() => view(null)}>
            <Back size={13} />
            {t('settings.backToSessions')}
          </Button>
          <strong className="acp-cut">
            {record.chat.title || t('error.newChat')}
          </strong>
        </div>
        <Activity events={record.events} bus={bus} history />
        {!record.events.length && <small>{t('settings.emptyHistory')}</small>}
        {record.next && (
          <Button
            disabled={s.pending}
            onClick={() => read(record.chat, record.next!)}
          >
            {t('settings.more')}
          </Button>
        )}
      </section>
    )
  const pluginLabel = t('settings.pluginSessions')
  const agentLabel = t('settings.agentSessions', { name: a.name })
  // A refreshed client can still be connected to a host that returns all chats.
  const chats = s.chats ?? []
  const visibleChats = chats.slice(0, s.chatLimit ?? chatPageSize)
  const source = remote ? 'agent' : 'plugin'
  const selectSource = (next: string) => {
    if (s.pending || next === source) return
    edit(null)
    if (next === 'plugin') list(null)
    else void page()
  }
  // The running DSH supplies the primitives, which can predate the build SDK.
  const panel =
    sc?.list && typeof SegmentedControl === 'function'
      ? {
          id: `${tabsId}-${source}-panel`,
          role: 'tabpanel',
          'aria-labelledby': `${tabsId}-${source}`,
        }
      : undefined
  return (
    <section className="acp-group">
      <div className="acp-line">
        <strong className="acp-grow">
          {sc?.list ? t('settings.sessions') : pluginLabel}
        </strong>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => start({ fresh: true }, t('settings.newSession'))}
        >
          {t('settings.newSession')}
        </Button>
      </div>
      {sc?.options && (
        <Checkbox
          label={t('settings.previewOptions')}
          checked={preview}
          disabled={disabled}
          onChange={setPreview}
        />
      )}
      {sc?.list &&
        (panel ? (
          <SegmentedControl
            id={tabsId}
            className="acp-session-tabs"
            label={t('settings.sessions')}
            value={source}
            options={[
              { value: 'plugin', label: pluginLabel },
              { value: 'agent', label: agentLabel, title: agentLabel },
            ]}
            disabled={s.pending}
            onChange={selectSource}
          />
        ) : (
          <Choice
            label={t('settings.sessions')}
            value={source}
            items={[
              { id: 'plugin', label: pluginLabel },
              { id: 'agent', label: agentLabel },
            ]}
            disabled={s.pending}
            onChange={selectSource}
          />
        ))}
      {editing && sc?.title && (
        <form
          className="acp-line"
          onSubmit={(event) => {
            event.preventDefault()
            void bus.run('rename', editing, (title) => {
              list(
                (prev) =>
                  prev && {
                    ...prev,
                    sessions: prev.sessions.map((x) =>
                      x.sessionId === editing.sid ? { ...x, title } : x,
                    ),
                  },
              )
              edit(null)
            })
          }}
        >
          <Input
            className="acp-grow"
            autoFocus
            required
            maxLength={8192}
            aria-label={t('settings.sessionTitle')}
            value={editing.title}
            onChange={(event) =>
              edit({ ...editing, title: event.currentTarget.value })
            }
          />
          <Button
            type="submit"
            size="sm"
            disabled={s.pending || !editing.title.trim()}
          >
            {t('settings.save')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={s.pending}
            onClick={() => edit(null)}
          >
            {t('settings.cancel')}
          </Button>
        </form>
      )}
      {remote ? (
        <div className="acp-session-panel" {...panel}>
          {!remote.sessions.length && (
            <small>{t('settings.noRemote', { name: a.name })}</small>
          )}
          {remote.sessions.slice(0, remote.visible).map((x) => {
            const blocked = disabled || x.cwd !== s.cwd
            return (
              <SessionListItem
                key={x.sessionId}
                sid={x.sessionId}
                title={x.title || x.sessionId}
                updatedAt={x.updatedAt}
                directories={[
                  ...(x.cwd !== s.cwd ? [x.cwd] : []),
                  ...(x.additionalDirectories ?? []),
                ]}
              >
                {rename(x.sessionId, x.title, x.cwd !== s.cwd)}
                {caps?.loadSession && (
                  <Button
                    size="sm"
                    disabled={blocked}
                    onClick={() =>
                      start(
                        { mode: 'load', sid: x.sessionId },
                        x.title || x.sessionId,
                      )
                    }
                  >
                    {t('settings.load')}
                  </Button>
                )}
                {sc?.resume && (
                  <Button
                    size="sm"
                    disabled={blocked}
                    onClick={() =>
                      start(
                        { mode: 'resume', sid: x.sessionId },
                        x.title || x.sessionId,
                      )
                    }
                  >
                    {t('settings.resume')}
                  </Button>
                )}
                {sc?.delete && (
                  <Button
                    size="sm"
                    disabled={blocked}
                    onClick={() => del({ sid: x.sessionId })}
                  >
                    {t('settings.delete')}
                  </Button>
                )}
              </SessionListItem>
            )
          })}
          {(remote.visible < remote.sessions.length || remote.next != null) && (
            <Button size="sm" disabled={s.pending} onClick={page}>
              {t('settings.more')}
            </Button>
          )}
        </div>
      ) : (
        <div className="acp-session-panel" {...panel}>
          {!visibleChats.length && (
            <small>{t('settings.emptyWorkspace', { name: a.name })}</small>
          )}
          {visibleChats.map((c) => (
            <SessionListItem
              key={c.id}
              sid={c.sid}
              title={c.title || t('error.newChat')}
              updatedAt={JSON.parse(c.meta).updatedAt || c.updated}
              onView={() => read(c)}
            >
              {rename(c.sid, c.title)}
              {c.id === current?.id && s.active ? (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => bus.run('close', { id: c.id })}
                >
                  {t('settings.close')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => start({ chat: c.id }, c.title || c.sid)}
                >
                  {t('settings.resume')}
                </Button>
              )}
              <Button
                size="sm"
                disabled={disabled}
                onClick={() =>
                  confirm(t('settings.forgetConfirm', { name: a.name })) &&
                  bus.run('forget', { id: c.id })
                }
              >
                {t('settings.remove')}
              </Button>
              {sc?.delete && (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => del({ id: c.id })}
                >
                  {t('settings.delete')}
                </Button>
              )}
            </SessionListItem>
          ))}
          {(visibleChats.length < chats.length || s.hasMoreChats) && (
            <Button
              size="sm"
              disabled={s.pending}
              onClick={() => {
                const chatLimit = visibleChats.length + chatPageSize
                bus.update({ chatLimit })
                if (s.hasMoreChats && chatLimit > chats.length)
                  void bus.refresh()
              }}
            >
              {t('settings.more')}
            </Button>
          )}
        </div>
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
        {s.offline ? (
          <Button onClick={bus.refresh}>{t('settings.retry')}</Button>
        ) : (
          <>
            <StateDot state="ongoing" /> {t('settings.reading')}
          </>
        )}
      </div>
    )
  const current = s.selected?.agent === a.id ? s.selected : null
  const noticeKey =
    s.noticeKey === 'error.signedIn' && !current
      ? 'settings.loginSuccess'
      : s.noticeKey
  const disabled = s.pending || s.busy
  const caps = s.info?.agentCapabilities
  const bind = (extra: Bind) =>
    bus.run('bind', { agent: a.id, ...extra }, bus.close)
  return (
    <div className="acp-stack" key={a.id}>
      <div className="acp-line">
        <Choice
          disabled={s.pending}
          label={t('settings.chooseAgent')}
          value={a.id}
          items={s.agents.map((x) => ({
            id: x.id,
            label: x.name,
            icon: <AgentIcon registryId={x.registryId} name={x.name} />,
          }))}
          onChange={(id) => bus.show('manage', id)}
        />
        {current && <Tag tone="success">{t('settings.current')}</Tag>}
        <div className="acp-grow" />
        <Button
          size="sm"
          disabled={s.pending}
          onClick={() => bus.show('browse')}
        >
          <Plus size={14} />
          {t('settings.addAgent')}
        </Button>
      </div>
      <div className="acp-tint">
        <div className="acp-line">
          <StateDot
            state={
              s.pending ||
              s.connectionState === 'connecting' ||
              (!!current && !!s.busyReason && s.busyReason !== 'queued')
                ? 'ongoing'
                : current && s.busyReason === 'queued'
                  ? 'warning'
                  : s.info
                    ? 'done'
                    : 'idle'
            }
          />
          <strong className="acp-grow">
            {s.pending
              ? t('settings.working')
              : s.connectionState === 'connecting'
                ? t('menu.statusConnecting')
                : s.info
                  ? t('settings.connected', {
                      name:
                        s.info.agentInfo?.title ||
                        s.info.agentInfo?.name ||
                        a.name,
                      version: s.info.protocolVersion,
                    })
                  : t('settings.disconnected')}
          </strong>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => bus.show('edit', a.id)}
          >
            {t('settings.edit')}
          </Button>
        </div>
        {current && (
          <small>
            {busyLabel(s) ||
              (s.active
                ? t('settings.sessionActive')
                : s.connectionState === 'standby'
                  ? t('settings.standby')
                  : t('settings.disconnected'))}
          </small>
        )}
        <code>{formatCommand(a)}</code>
        <small>{s.cwd}</small>
      </div>
      {(s.message || noticeKey || s.notice) && (
        <small role="status">
          {display(s.message) || (noticeKey ? t(noticeKey) : s.notice)}
        </small>
      )}
      <div className="acp-actions">
        {current ? (
          <Button
            disabled={disabled}
            onClick={() =>
              bus.run('reconnect', {}, () =>
                bus.update({ message: () => t('settings.reconnected') }),
              )
            }
          >
            {t('settings.reconnect')}
          </Button>
        ) : (
          <Button
            disabled={disabled}
            onClick={() => bus.run(s.info ? 'disconnect' : 'connect', {})}
          >
            {s.info ? t('settings.disconnect') : t('settings.testConnection')}
          </Button>
        )}
        {current && s.info && (
          <Button disabled={disabled} onClick={() => bus.run('disconnect', {})}>
            {t('settings.disconnect')}
          </Button>
        )}
        {(current || s.busy || s.pending || s.info) && (
          <Button
            onClick={() =>
              bus.run('reset', { disconnect: true }, () =>
                bus.update({ message: () => t('settings.resetDone') }),
              )
            }
          >
            {t('settings.forceReset')}
          </Button>
        )}
        {current ? (
          <Button disabled={disabled} onClick={() => bind({ agent: '' })}>
            {t('settings.switchNative')}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={disabled}
            onClick={() => bind({})}
          >
            {t('settings.use')}
          </Button>
        )}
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
          <span className="acp-grow">
            {t('settings.openFiles')}
            <small>{t('settings.openFilesHint')}</small>
          </span>
          <Switch
            label={t('settings.openFiles')}
            checked={followsFiles(s)}
            onChange={(follow) => bus.update({ follow })}
          />
        </div>
      )}
      <Auth a={a} s={s} bus={bus} />
      {caps && (
        <details className="acp-group">
          <summary>{t('settings.capabilities')}</summary>
          <pre>{JSON.stringify(caps, null, 2)}</pre>
        </details>
      )}
      <div className="acp-footer">
        {bus.openSettings ? (
          <Button
            size="sm"
            variant="outline"
            disabled={s.pending}
            onClick={() => {
              bus.close()
              bus.openSettings?.()
            }}
          >
            {t('settings.openGlobal')}
          </Button>
        ) : (
          <small>{t('settings.globalPath')}</small>
        )}
      </div>
      <History
        key={s.cwd}
        s={s}
        bus={bus}
        a={a}
        current={current}
        bind={bind}
        disabled={disabled}
      />
    </div>
  )
}
