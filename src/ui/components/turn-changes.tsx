import React, { useEffect, useMemo, useState } from 'react'
import {
  FileTypeIcon,
  IconChevronDownOutlineRegular as Down,
  IconChevronUpOutlineRegular as Up,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TurnChangedFile, TurnChangesEvent } from '../../shared/events.js'
import type { TurnTailProps } from '../types.js'
import { useTurnEvents } from '../hooks/use-session.js'
import { t } from '../locales/index.js'
import { Difference } from './tool-blocks.js'

const COLLAPSED_ROWS = 4
const GROUPED = new Intl.NumberFormat('en-US')

function basename(path: string) {
  const normalized = path.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function hasInlineDiff(file: TurnChangedFile) {
  return (
    !file.binary &&
    !file.oversized &&
    (file.oldText !== undefined || file.newText !== undefined)
  )
}

function Counts({
  added,
  deleted,
  binary,
  oversized,
  isDeletedFile,
}: {
  added: number
  deleted: number
  binary?: boolean
  oversized?: boolean
  isDeletedFile?: boolean
}) {
  if (binary) return <span>{t('message.changedBinary')}</span>
  if (oversized) return <span>{t('message.changedOversized')}</span>
  return (
    <>
      {isDeletedFile && (
        <span className="acp-changes-tag">{t('message.changedDeleted')}</span>
      )}
      <span className="acp-changes-added">+{GROUPED.format(added)}</span>
      <span className="acp-changes-deleted">-{GROUPED.format(deleted)}</span>
    </>
  )
}

export function TurnChangesCard({
  changes,
  onOpenFile,
}: {
  changes: TurnChangesEvent
  onOpenFile: (path: string) => void
}) {
  const [expandedList, setExpandedList] = useState(false)
  const [openDiff, setOpenDiff] = useState<string | null>(null)
  const singleFile = changes.total === 1 ? changes.files[0] : undefined
  const foldable = changes.files.length > COLLAPSED_ROWS
  const rows =
    foldable && !expandedList
      ? changes.files.slice(0, COLLAPSED_ROWS)
      : changes.files

  const toggleFile = (file: TurnChangedFile) => {
    if (hasInlineDiff(file)) {
      setOpenDiff((cur) => (cur === file.display ? null : file.display))
    } else if (file.newText !== null) {
      onOpenFile(file.path)
    }
  }

  return (
    <div
      className="acp-ui acp-changes-card"
      data-acp-changed-files
      data-single={singleFile !== undefined || undefined}
    >
      {singleFile ? (
        <>
          <div className="acp-changes-header-wrap">
            <button
              type="button"
              className="acp-changes-header"
              aria-expanded={
                hasInlineDiff(singleFile)
                  ? openDiff === singleFile.display
                  : undefined
              }
              aria-label={t('message.changedViewDiff', {
                name: singleFile.display,
              })}
              onClick={() => toggleFile(singleFile)}
            >
              <span className="acp-changes-tile">
                <FileTypeIcon path={singleFile.path} size={20} />
              </span>
              <span className="acp-changes-titles">
                <span className="acp-changes-title">
                  {t('message.changedSingle', {
                    name: basename(singleFile.display),
                  })}
                </span>
                <span className="acp-changes-stat">
                  <span className="acp-changes-stat-counts">
                    <Counts
                      added={singleFile.added}
                      deleted={singleFile.deleted}
                      binary={singleFile.binary}
                      oversized={singleFile.oversized}
                      isDeletedFile={singleFile.newText === null}
                    />
                  </span>
                </span>
              </span>
            </button>
            {singleFile.newText !== null && (
              <button
                type="button"
                className="acp-changes-open"
                aria-label={t('message.changedOpenFile', {
                  name: singleFile.display,
                })}
                onClick={() => onOpenFile(singleFile.path)}
              >
                {t('message.changedOpen')}
              </button>
            )}
          </div>
          {openDiff === singleFile.display && hasInlineDiff(singleFile) && (
            <div className="acp-changes-diff">
              <Difference
                path={singleFile.display}
                before={singleFile.oldText ?? null}
                after={singleFile.newText ?? ''}
              />
            </div>
          )}
        </>
      ) : (
        <>
          <div className="acp-changes-header acp-changes-header-static">
            <span className="acp-changes-tile">
              <FileTypeIcon kind="code" size={20} />
            </span>
            <span className="acp-changes-titles">
              <span className="acp-changes-title">
                {t('message.changedTitle', { count: String(changes.total) })}
              </span>
              <span className="acp-changes-stat">
                <span className="acp-changes-stat-counts">
                  <Counts added={changes.added} deleted={changes.deleted} />
                </span>
              </span>
            </span>
          </div>
          <ul className="acp-changes-list">
            {rows.map((file) => {
              const diffable = hasInlineDiff(file)
              const active = openDiff === file.display
              const deletedFile = file.newText === null
              return (
                <li key={file.display} className="acp-changes-item">
                  <div className="acp-changes-row-wrap">
                    <button
                      type="button"
                      className="acp-changes-row"
                      aria-expanded={diffable ? active : undefined}
                      aria-label={
                        diffable
                          ? t('message.changedViewDiff', { name: file.display })
                          : t('message.changedOpenFile', { name: file.display })
                      }
                      onClick={() => toggleFile(file)}
                    >
                      <span className="acp-changes-path" title={file.display}>
                        {file.display}
                      </span>
                      <span className="acp-changes-counts">
                        <Counts
                          added={file.added}
                          deleted={file.deleted}
                          binary={file.binary}
                          oversized={file.oversized}
                          isDeletedFile={deletedFile}
                        />
                      </span>
                    </button>
                    {!deletedFile && (
                      <button
                        type="button"
                        className="acp-changes-open acp-changes-row-open"
                        aria-label={t('message.changedOpenFile', {
                          name: file.display,
                        })}
                        onClick={() => onOpenFile(file.path)}
                      >
                        {t('message.changedOpen')}
                      </button>
                    )}
                  </div>
                  {active && diffable && (
                    <div className="acp-changes-diff">
                      <Difference
                        path={file.display}
                        before={file.oldText ?? null}
                        after={file.newText ?? ''}
                      />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          {foldable && (
            <button
              type="button"
              className="acp-changes-toggle"
              aria-expanded={expandedList}
              onClick={() => setExpandedList((v) => !v)}
            >
              <span>
                {expandedList
                  ? t('message.changedCollapse')
                  : t('message.changedAll', {
                      count: String(changes.files.length),
                    })}
              </span>
              {expandedList ? <Up size={14} /> : <Down size={14} />}
            </button>
          )}
        </>
      )}
    </div>
  )
}

export function TurnChangesTail({ bus, turn, openFile }: TurnTailProps) {
  const turnNumber = turn.turn
  useEffect(() => {
    const state = bus.get()
    if (state.selected && !state.turnVersions?.[turnNumber]) {
      void bus.refresh()
    }
  }, [bus, turnNumber])

  const events = useTurnEvents(bus, turnNumber, true)
  const changes = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (event?.sessionUpdate === 'turn_changes' && event.files.length > 0) {
        return event
      }
    }
    return null
  }, [events])

  if (!changes) return null
  return (
    <TurnChangesCard
      changes={changes}
      onOpenFile={(path) => (openFile ? openFile(path) : bus.openFile(path))}
    />
  )
}
