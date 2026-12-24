import { t } from '../locales/index.js'
import React, { useEffect, useState } from 'react'
import {
  Button,
  IconCloseOutlineRegular as Close,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Child, StoredEvent } from '../../shared/events.js'
import type { Channel, Props } from '../types.js'
import { Transcript } from './messages.js'
import { transcripts } from '../adapters/project-events.js'

function ChildLog({
  bus,
  id,
  child,
}: {
  bus: Channel
  id: string
  child: Child
}) {
  const [events, set] = useState<StoredEvent[]>([])
  const [failed, error] = useState(false)
  useEffect(() => {
    let stale = false,
      timer: ReturnType<typeof setTimeout>,
      after = 0
    async function read() {
      try {
        const result = await bus.request('childEvents', {
          id,
          childId: child.id,
          after,
        })
        if (stale) return
        error(false)
        const page = transcripts(result.events).children.get(child.id)
        if (page?.length) set((old) => [...old, ...page])
        after = result.after
        timer = setTimeout(read, result.more ? 0 : 1200)
      } catch {
        if (!stale) {
          error(true)
          timer = setTimeout(read, 3000)
        }
      }
    }
    void read()
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [bus, id, child.id])
  return (
    <>
      {failed && <small>{t('message.childLog')}</small>}
      <Transcript
        events={events}
        subject={child.id}
        bus={bus}
        live={child.state === 'running' || child.state === 'requires_action'}
      />
    </>
  )
}

function stateLabel(c: Child) {
  if (c.cancelling) return t('message.stopRequested')
  switch (c.state) {
    case 'running':
      return t('message.progress')
    case 'requires_action':
      return t('message.waiting')
    case 'idle':
      return c.reason === 'cancelled'
        ? t('message.cancelled')
        : c.reason === 'error'
          ? t('message.executionFailed')
          : c.reason === 'end_turn'
            ? t('message.completed')
            : c.reason
              ? c.reason
              : t('message.idle')
    default:
      return c.state || t('message.unconfirmed')
  }
}

export function SessionUpdates({ s, bus }: Props) {
  const [focus, show] = useState<string>()
  const id = s.selected!.id
  const children = s.children ?? []
  const names = new Map(children.map((c) => [c.id, c.title || c.id]))
  return (
    <>
      {s.notices?.map((n) => (
        <div className="acp-line acp-tint" key={n.id} role="status">
          <div className="acp-grow">
            <strong className={n.severity === 'error' ? 'acp-error' : ''}>
              {n.childId && (names.get(n.childId) ?? n.childId) + ' · '}
              {n.severity === 'error'
                ? t('message.error') + ' · '
                : n.severity === 'warning'
                  ? t('message.notice') + ' · '
                  : ''}
              {n.title}
            </strong>
            <small>{n.description}</small>
          </div>
          <Button
            aria-label={t('message.dismiss')}
            size="sm"
            onClick={() => bus.run('dismissNotice', { id, noticeId: n.id })}
          >
            <Close size={14} />
          </Button>
        </div>
      ))}
      {s.preferences?.showChildren !== false && !!children.length && (
        <details
          className="acp-tasks"
          onToggle={(e) => {
            if (!e.currentTarget.open) show(undefined)
          }}
        >
          <summary>
            {t('message.tasks', {
              count: children.length,
              running: children.filter((c) => c.state === 'running').length,
            })}
          </summary>
          {children.map((c) => (
            <div key={c.id} className="acp-child">
              <div className="acp-line">
                <button
                  type="button"
                  className="acp-history acp-grow"
                  aria-expanded={focus === c.id}
                  onClick={() => show(c.id === focus ? undefined : c.id)}
                >
                  {names.get(c.id)} · {stateLabel(c)}
                  <small>
                    {names.has(c.parent) &&
                      t('message.from', { name: names.get(c.parent) }) + ' · '}
                    {c.description}
                  </small>
                </button>
                {c.cancelKey && c.state !== 'idle' && (
                  <Button
                    size="sm"
                    disabled={s.pending || c.cancelling}
                    onClick={() =>
                      bus.run('cancelChild', {
                        id,
                        childId: c.id,
                        cancelKey: c.cancelKey!,
                      })
                    }
                  >
                    {t('message.stopChild')}
                  </Button>
                )}
              </div>
              {focus === c.id && (
                <>
                  {c.error && (
                    <small className="acp-error">
                      {c.error.message} ({c.error.code})
                    </small>
                  )}
                  <small>
                    {[
                      c.cwd,
                      ...(c.effectiveAdditionalDirectories ??
                        c.additionalDirectories ??
                        []),
                      c.mode
                        ? t('message.modeLabel', { mode: c.mode })
                        : undefined,
                      ...(c.config?.map((label, i) => {
                        const option = c.booleanConfig?.[i]
                        return option
                          ? option.name +
                              ' · ' +
                              t(option.value ? 'message.on' : 'message.off')
                          : label
                      }) ?? []),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  <ChildLog bus={bus} id={id} child={c} />
                </>
              )}
            </div>
          ))}
        </details>
      )}
    </>
  )
}
