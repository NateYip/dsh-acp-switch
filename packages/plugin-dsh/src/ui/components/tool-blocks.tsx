import { t } from '../locales/index.js'
import React from 'react'
import {
  DiffBlock,
  ReadBlock,
  TerminalBlock,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TerminalEvent } from '../../shared/events.js'
import { sanitizeTerminalText } from '../adapters/project-events.js'
const expand = (n: number) =>
  n === 1 ? t('message.expandOne') : t('message.expand', { n })
const labels = () => ({
  codeLabel: t('message.code'),
  wrapLabel: t('message.wrap'),
  unwrapLabel: t('message.unwrap'),
  copy: t('message.copy'),
  copied: t('message.copied'),
  collapse: t('message.collapse'),
  collapseAria: t('message.collapseContent'),
  expand,
  expandAria: expand,
  window: (n: number, total: number) => t('message.window', { n, total }),
  commandLine: (n: number) => t('message.commandLine', { n }),
  signal: (s: string) => t('message.signal', { signal: s }),
  exitCode: (code: number) => t('message.exitCode', { code }),
  noExitCode: t('message.noExitCode'),
  running: t('message.running'),
  failed: t('message.executionFailed'),
  done: t('message.completed'),
  noOutput: t('message.noOutput'),
})
export function FileRead({
  text,
  path,
  line = 1,
}: {
  text: string
  path?: string
  line?: number
}) {
  const lines = text
    .split(/\r?\n/)
    .map((text, i) => ({ number: i + line, text }))
  return (
    <ReadBlock
      label={path}
      lines={lines}
      totalLines={lines.length}
      labels={labels()}
    />
  )
}
export function Difference({
  path,
  before,
  after,
}: {
  path: string
  before?: string | null
  after: string
}) {
  return (
    <DiffBlock
      diffs={[{ path, oldText: before ?? null, newText: after }]}
      labels={labels()}
    />
  )
}
export function Terminal({
  t: terminal,
  id,
  live,
}: {
  t?: TerminalEvent
  id: string
  live: boolean
}) {
  if (!terminal)
    return (
      <small>
        {t('message.terminal')} · {id}
      </small>
    )
  return (
    <>
      {terminal.truncated && <small>{t('message.truncated')}</small>}
      <TerminalBlock
        command={terminal.command ?? id}
        cwd={terminal.cwd}
        output={sanitizeTerminalText(terminal.output)}
        running={live && !terminal.exitStatus}
        runStateDot={live || !!terminal.exitStatus}
        exitCode={terminal.exitStatus?.exitCode}
        signal={terminal.exitStatus?.signal ?? undefined}
        labels={labels()}
      />
    </>
  )
}
// Agent-owned tools can also return plain text without a client terminal ID.
export function CommandOutput({
  title,
  output,
}: {
  title: string
  output: string
}) {
  return (
    <TerminalBlock
      command={title}
      output={sanitizeTerminalText(output)}
      runStateDot={false}
      labels={labels()}
    />
  )
}
