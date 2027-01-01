import React, { useState } from 'react'
import {
  Button,
  Input,
  Menu,
  Switch,
  writeClipboard,
  IconChevronDownOutlineRegular as Down,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  defaults,
  maxIdleMinutes,
  type Preferences,
} from '../../shared/preferences.js'
import type { Rpc } from '../../shared/contracts.js'
import type { Props, UiContext } from '../types.js'
import { channel } from '../api/channel.js'
import { useData } from '../hooks/use-session.js'
import { display, language, t } from '../locales/index.js'
import { GlobalAgents } from './global-agents.js'
import { AboutUpdates } from './about-updates.js'
import { DiagnosticsFeedback } from './diagnostics-feedback.js'
import type { Updates } from '../api/updates.js'

function same(a: Preferences, b: Preferences) {
  return (Object.keys(defaults) as (keyof Preferences)[]).every(
    (key) => a[key] === b[key],
  )
}

function PreferencesForm({ bus, s, saved }: Props & { saved: Preferences }) {
  const [edit, setEdit] = useState<{
    previous: Preferences
    next: Preferences
  } | null>(null)
  const [open, toggle] = useState(false)
  const previous = edit?.previous ?? saved
  const next = edit?.next ?? saved
  const stale = !same(previous, saved)
  const busy = !!s.pending || !!s.offline
  const update = (patch: Partial<Preferences>) => {
    const value = { ...next, ...patch }
    setEdit(same(value, saved) ? null : { previous, next: value })
    bus.update({ message: null })
  }
  const items = [
    { id: 'native', label: t('menu.native') },
    ...s.agents.map((a) => ({ id: a.id, label: a.name })),
  ]
  const choice = items.find(
    (item) => item.id === (next.defaultAgent || 'native'),
  )
  const managed = s.gatewayMode === 'environment'
  const running = s.gatewayMode === 'local'
  const validIdle =
    Number.isInteger(next.idleReleaseMinutes) &&
    next.idleReleaseMinutes >= 0 &&
    next.idleReleaseMinutes <= maxIdleMinutes
  const valid =
    Number.isInteger(next.gatewayPort) &&
    next.gatewayPort >= 1024 &&
    next.gatewayPort <= 65535
  const portChanged = next.gatewayPort !== saved.gatewayPort
  const switches = [
    ['follow', 'settings.openFiles'],
    ['showChildren', 'plugin.children'],
    ['showUsage', 'plugin.usage'],
    ['syncSwitchContext', 'plugin.syncSwitchContext'],
    ['shareToolDetails', 'plugin.shareToolDetails'],
  ] as const
  return (
    <>
      <section className="acp-stack acp-group">
        <strong>{t('plugin.general')}</strong>
        <div className="acp-line">
          <span className="acp-grow">{t('plugin.agent')}</span>
          <Menu
            open={open}
            portal
            compact
            autoFocus
            maxVisibleRows={8}
            items={items}
            selectedId={choice?.id}
            onClose={() => toggle(false)}
            onSelect={(id) => {
              toggle(false)
              update({ defaultAgent: id === 'native' ? '' : id })
            }}
            anchor={
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`${t('plugin.agent')} · ${choice?.label ?? t('settings.chooseAgent')}`}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => toggle(!open)}
              >
                <span className="acp-cut">
                  {choice?.label ?? t('settings.chooseAgent')}
                </span>
                <Down size={12} />
              </Button>
            }
          />
        </div>
        <small>{t('plugin.hint')}</small>
        {!choice && (
          <small className="acp-error" role="alert">
            {t('plugin.missing')}
          </small>
        )}
        {switches.map(([field, key]) => (
          <div className="acp-line" key={field}>
            <span className="acp-grow">
              {t(key)}
              {field === 'follow' && (
                <small>{t('settings.openFilesDefault')}</small>
              )}
            </span>
            <Switch
              checked={next[field]}
              disabled={
                busy ||
                (field === 'shareToolDetails' && !next.syncSwitchContext)
              }
              label={t(key)}
              onChange={(v) => update({ [field]: v })}
            />
          </div>
        ))}
        <small>{t('plugin.shareToolDetailsHint')}</small>
        <label>
          {t('plugin.idle')}
          <Input
            type="number"
            min={0}
            max={maxIdleMinutes}
            step={1}
            disabled={busy}
            value={
              Number.isNaN(next.idleReleaseMinutes)
                ? ''
                : next.idleReleaseMinutes
            }
            onChange={(e) =>
              update({ idleReleaseMinutes: e.currentTarget.valueAsNumber })
            }
          />
        </label>
        <small className={validIdle ? '' : 'acp-error'}>
          {t(validIdle ? 'plugin.idleHint' : 'plugin.idleInvalid')}
        </small>
        {!managed && (
          <>
            <label>
              {t('plugin.port')}
              <Input
                type="number"
                min={1024}
                max={65535}
                step={1}
                disabled={busy}
                value={Number.isNaN(next.gatewayPort) ? '' : next.gatewayPort}
                onChange={(e) =>
                  update({ gatewayPort: e.currentTarget.valueAsNumber })
                }
              />
            </label>
            <small className={valid ? '' : 'acp-error'}>
              {t(valid ? 'plugin.portHint' : 'plugin.invalid')}
            </small>
          </>
        )}
        {stale && (
          <small role="alert" className="acp-error">
            {t('plugin.changed')}
          </small>
        )}
        <div className="acp-actions">
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              update({
                ...defaults,
                ...(managed && { gatewayPort: saved.gatewayPort }),
              })
            }
          >
            {t('plugin.reset')}
          </Button>
          {edit && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setEdit(null)
                bus.update({ error: null })
                void bus.refresh()
              }}
            >
              {t('plugin.reload')}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !edit || !valid || !validIdle || !choice || stale}
            onClick={() =>
              bus.run('savePreferences', { previous, next }, () => {
                setEdit(null)
                bus.update({
                  preferences: next,
                  message: () => t('plugin.saved'),
                })
              })
            }
          >
            {t('settings.save')}
          </Button>
        </div>
      </section>
      <section className="acp-stack acp-group">
        <strong>
          {t('settings.gateway', {
            address: s.gatewayKey
              ? t(s.gatewayKey, { name: s.gatewayName ?? '' })
              : (s.gateway ?? ''),
          })}
        </strong>
        {!managed && (
          <div className="acp-line">
            <span className="acp-grow">{t('settings.enableGateway')}</span>
            {running && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  bus.run('gateway', { action: 'copy' }, async (token) => {
                    const copied = token && (await writeClipboard(token))
                    bus.update({
                      message: () =>
                        t(
                          copied
                            ? 'settings.tokenCopied'
                            : 'settings.copyFailed',
                        ),
                    })
                  })
                }
              >
                {t('settings.copyToken')}
              </Button>
            )}
            <Switch
              label={t('settings.enableGateway')}
              checked={running}
              disabled={busy || (!running && portChanged)}
              onChange={(on) =>
                bus.run('gateway', { action: on ? 'start' : 'stop' })
              }
            />
          </div>
        )}
        <small>
          {t(
            managed
              ? 'settings.environment'
              : !running && portChanged
                ? 'plugin.saveFirst'
                : 'settings.gatewayWarning',
          )}
        </small>
      </section>
    </>
  )
}

export function PluginSettings({
  ctx,
  rpc,
  updates,
}: {
  ctx: UiContext
  rpc: Rpc
  updates: Updates
}) {
  const [bus] = useState(() => channel(ctx, null, rpc))
  const s = useData(bus)
  return (
    <div className="acp-ui acp-stack acp-global">
      {(s.error || s.offline || s.message) && (
        <div className="acp-global-feedback acp-tint">
          {s.error && (
            <div role="alert" className="acp-error">
              {display(s.error)}
            </div>
          )}
          {s.offline && (
            <Button size="sm" onClick={bus.refresh}>
              {t('settings.retry')}
            </Button>
          )}
          {s.message && <div role="status">{display(s.message)}</div>}
        </div>
      )}
      {s.preferences ? (
        <>
          <fieldset className="acp-global-fields" disabled={s.offline}>
            <GlobalAgents s={s} bus={bus} />
          </fieldset>
          <PreferencesForm s={s} bus={bus} saved={s.preferences} />
          <AboutUpdates
            updates={updates}
            disabled={!!s.pending || !!s.offline}
          />
          <DiagnosticsFeedback
            rpc={rpc}
            disabled={!!s.pending || !!s.offline}
          />
        </>
      ) : (
        !s.offline && <small role="status">{t('settings.reading')}</small>
      )}
      <a
        href={
          language() === 'zh'
            ? 'https://github.com/NateYip/dsh-acp-switch/blob/master/README_zh-CN.md'
            : 'https://github.com/NateYip/dsh-acp-switch#readme'
        }
        target="_blank"
        rel="noopener noreferrer"
      >
        {t('plugin.docs')}
      </a>
    </div>
  )
}
