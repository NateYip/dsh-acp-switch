import React, { useState, useSyncExternalStore } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Updates } from '../api/updates.js'
import { language, t } from '../locales/index.js'

const repo = 'https://github.com/NateYip/dsh-acp-switch'

export function AboutUpdates({
  updates,
  disabled,
}: {
  updates: Updates
  disabled: boolean
}) {
  const { info, pending, failed, available } = useSyncExternalStore(
    updates.subscribe,
    updates.get,
  )
  const [confirmation, confirm] = useState<string>()
  const busy = disabled || !!pending
  const error = failed || info?.error
  const token =
    available && !error && info?.source !== 'local' ? info?.token : undefined
  const confirming = token && token === confirmation
  return (
    <section className="acp-stack acp-group">
      <div className="acp-line">
        <strong className="acp-grow">{t('updates.title')}</strong>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !!confirming}
          onClick={() =>
            void updates.run({ action: info ? 'check' : 'status' })
          }
        >
          {t(
            !info && !failed
              ? 'settings.reading'
              : !info
                ? 'settings.retry'
                : pending === 'check'
                  ? 'updates.checking'
                  : 'updates.check',
          )}
        </Button>
      </div>
      {info && (
        <>
          <div className="acp-line">
            <span className="acp-grow">ACP Switch · v{info.current}</span>
            <small>{t(`updates.${info.source}`)}</small>
          </div>
          <div className="acp-line">
            <span className="acp-grow">{t('updates.auto')}</span>
            <Switch
              label={t('updates.auto')}
              checked={info.auto}
              disabled={busy || !!confirming}
              onChange={(on) =>
                void updates.run({ action: on ? 'enable' : 'disable' })
              }
            />
          </div>
          {info.checked != null && (
            <small>
              {t('updates.checked', {
                date: new Date(info.checked).toLocaleString(
                  language() === 'zh' ? 'zh-CN' : 'en',
                ),
              })}
            </small>
          )}
          {!error && info.latest && !info.outcome && (
            <div role="status">
              {t(available ? 'updates.new' : 'updates.current', {
                version: info.latest,
              })}
            </div>
          )}
          {info.source === 'local' && <small>{t('updates.localHint')}</small>}
          {available &&
            !token &&
            !error &&
            info.source !== 'local' &&
            !info.outcome && <small>{t('updates.manual')}</small>}
          {info.outcome && !error && (
            <div role="status">{t(`updates.${info.outcome}`)}</div>
          )}
          {pending === 'install' ? (
            <div role="status">{t('updates.installing')}</div>
          ) : (
            token &&
            (confirming ? (
              <div className="acp-stack acp-tint">
                <span role="alert">
                  {t('updates.warning', { version: info.latest })}
                </span>
                <div className="acp-actions">
                  <Button size="sm" onClick={() => confirm(undefined)}>
                    {t('settings.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      confirm(undefined)
                      void updates.run({ action: 'install', token })
                    }}
                  >
                    {t('updates.confirm')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="acp-actions">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => confirm(token)}
                >
                  {t('updates.install')}
                </Button>
              </div>
            ))
          )}
        </>
      )}
      {error && (
        <div role="alert" className="acp-error">
          {t('updates.error')}
        </div>
      )}
      <div className="acp-line">
        <a target="_blank" rel="noopener noreferrer" href={repo}>
          {t('updates.repo')}
        </a>
        <a
          target="_blank"
          rel="noopener noreferrer"
          href={`${repo}/commits/master/`}
        >
          {t('updates.log')}
        </a>
      </div>
    </section>
  )
}
