import React, { useCallback, useEffect, useState } from 'react'
import {
  Button,
  writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Results, Rpc } from '../../shared/contracts.js'
import { language, t } from '../locales/index.js'

type Diagnostics = Results['diagnostics']

export function DiagnosticsFeedback({
  rpc,
  disabled,
}: {
  rpc: Rpc
  disabled: boolean
}) {
  const [data, setData] = useState<Diagnostics | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (action: 'read' | 'clear' = 'read') => {
      setBusy(true)
      setError(null)
      try {
        const next = await rpc('diagnostics', {
          action,
          locale: language() === 'en' ? 'en' : 'zh',
        })
        setData(next)
        return next
      } catch {
        setError(t('diagnostics.failed'))
        return null
      } finally {
        setBusy(false)
      }
    },
    [rpc],
  )

  useEffect(() => {
    void load('read')
  }, [load])

  const unavailable = disabled || busy

  const copyLogs = async () => {
    setStatus(null)
    const next = await load('read')
    if (!next) return
    const copied = await writeClipboard(next.text)
    setStatus(
      copied
        ? t('diagnostics.copied', { count: String(next.count) })
        : t('settings.copyFailed'),
    )
  }

  const reportIssue = async () => {
    setStatus(null)
    const next = await load('read')
    if (!next) return
    const opened = window.open(next.issueUrl, '_blank', 'noopener,noreferrer')
    if (!opened) {
      const copied = await writeClipboard(next.text)
      setStatus(
        t(copied ? 'diagnostics.popupBlockedCopied' : 'diagnostics.popupBlocked'),
      )
    }
  }

  const clearLogs = async () => {
    setStatus(null)
    const next = await load('clear')
    if (next) setStatus(t('diagnostics.cleared'))
  }

  const toggleView = async () => {
    const nextOpen = !open
    setOpen(nextOpen)
    if (nextOpen) await load('read')
  }

  return (
    <section className="acp-stack acp-group">
      <div className="acp-line">
        <strong className="acp-grow">{t('diagnostics.title')}</strong>
        {data && (
          <small>
            {t('diagnostics.count', {
              count: String(data.count),
              max: String(data.maxEntries),
            })}
          </small>
        )}
      </div>
      <small>{t('diagnostics.hint')}</small>
      {data?.file && (
        <small className="acp-cut">
          {t('diagnostics.file', { path: data.file })}
        </small>
      )}
      <div className="acp-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={unavailable}
          onClick={() => void reportIssue()}
        >
          {t('diagnostics.report')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={unavailable}
          onClick={() => void copyLogs()}
        >
          {t('diagnostics.copy')}
        </Button>
        <Button
          size="sm"
          disabled={unavailable}
          onClick={() => void toggleView()}
        >
          {t(open ? 'diagnostics.hide' : 'diagnostics.view')}
        </Button>
        {data && data.count > 0 && (
          <Button
            size="sm"
            disabled={unavailable}
            onClick={() => void clearLogs()}
          >
            {t('diagnostics.clear')}
          </Button>
        )}
      </div>
      {status && <small role="status">{status}</small>}
      {error && (
        <small role="alert" className="acp-error">
          {error}
        </small>
      )}
      {data && (
        <a
          href={data.issueUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="acp-log-link"
        >
          {t('diagnostics.openDirect')}
        </a>
      )}
      {open && data && (
        <pre className="acp-log-box">
          {data.count ? data.text : t('diagnostics.empty')}
        </pre>
      )}
    </section>
  )
}
