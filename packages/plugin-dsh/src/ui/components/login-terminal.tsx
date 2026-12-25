import React, { useEffect, useRef, useState } from 'react'
import { t } from '../locales/index.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AuthMethodTerminal } from '@agentclientprotocol/sdk'
import type { Props } from '../types.js'
import { formatCommand } from '../../shared/command.js'
import type { Agent } from '../../shared/schemas.js'
import terminalCss from '@xterm/xterm/css/xterm.css'

type Target = { agent: string; cwd: string; methodId: string; key: string }
export function LoginAction({
  s,
  bus,
  a,
  method,
}: { a: Agent; method: AuthMethodTerminal } & Props) {
  const [target, set] = useState<Target>()
  if (!s.terminalLoginKey || !s.cwd) return null
  return (
    <details
      className="acp-tint"
      open={target ? true : undefined}
      onToggle={(e) => {
        if (!e.currentTarget.open) set(undefined)
      }}
    >
      <summary>{t('settings.terminalSignIn', { name: method.name })}</summary>
      <p>{method.description}</p>
      <small>{t('settings.terminalHint')}</small>
      <code dir="ltr">
        {formatCommand({ command: a.command, args: a.args })}
      </code>
      {!!method.args?.length && (
        <pre dir="ltr">
          {t('settings.args')} {JSON.stringify(method.args)}
        </pre>
      )}
      {!!Object.keys(method.env ?? {}).length && (
        <pre>
          {t('settings.extraEnv')} {JSON.stringify(method.env, null, 2)}
        </pre>
      )}
      {target ? (
        <LoginTerminal
          bus={bus}
          target={target}
          finish={() => set(undefined)}
        />
      ) : (
        <Button
          size="sm"
          disabled={s.pending || s.busy}
          onClick={() =>
            set({
              agent: a.id,
              cwd: s.cwd!,
              methodId: method.id,
              key: s.terminalLoginKey!,
            })
          }
        >
          {t('settings.startTerminal')}
        </Button>
      )}
    </details>
  )
}

function LoginTerminal({
  bus,
  target,
  finish,
}: {
  bus: Props['bus']
  target: Target
  finish: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const done = useRef(finish)
  done.current = finish
  useEffect(() => {
    let disposed = false,
      loginId: string | undefined,
      input = '',
      lastCols = 80,
      sending = false,
      dirty = false
    let resizeObserver: ResizeObserver | undefined
    let terminal: import('@xterm/xterm').Terminal | undefined
    const cancel = () => {
      if (loginId)
        void bus
          .request('loginIO', { ...target, loginId, cancel: true })
          .catch(() => {})
      loginId = undefined
    }
    async function run() {
      const { Terminal } = await import('@xterm/xterm')
      if (disposed || !host.current) return
      const node = host.current
      const shadow = node.shadowRoot ?? node.attachShadow({ mode: 'open' })
      const style = document.createElement('style')
      style.textContent = terminalCss
      const screen = document.createElement('div')
      shadow.replaceChildren(style, screen)
      terminal = new Terminal({
        cols: 80,
        rows: 20,
        fontSize: 12,
        scrollback: 500,
        linkHandler: null,
      })
      terminal.open(screen)
      terminal.focus()
      terminal.onData((data) => {
        if (input.length + data.length <= 65536) input += data
        wake()
      })
      loginId = await bus.request('terminalLogin', target)
      if (disposed) {
        cancel()
        return
      }
      resizeObserver = new ResizeObserver(() => {
        if (width() !== lastCols) wake()
      })
      resizeObserver.observe(node)
      wake()
    }
    const width = () =>
      Math.max(
        20,
        Math.min(180, Math.floor(((host.current?.clientWidth ?? 0) - 16) / 8)),
      )
    // Serialize PTY reads and writes. Output notification, input, resize
    // and stream reattachment are the only reasons to drain this buffer.
    function wake() {
      dirty = true
      if (!sending && loginId && !disposed) void flush().catch(failed)
    }
    async function flush() {
      sending = true
      while (dirty && !disposed && terminal && loginId) {
        dirty = false
        const cols = width()
        const resize = cols !== lastCols
        if (resize) terminal.resize(cols, 20)
        lastCols = cols
        const data = input
        input = ''
        const frame = await bus.request('loginIO', {
          ...target,
          loginId,
          input: data || undefined,
          cols: resize ? cols : undefined,
        })
        if (disposed) return
        if (frame.output) terminal.write(frame.output)
        if (frame.status !== 'running') {
          loginId = undefined
          bus.update(
            frame.status === 'success'
              ? { message: () => t('settings.terminalSuccess') }
              : { error: () => t('settings.terminalFailure') },
          )
          done.current()
          void bus.refresh()
        }
      }
      sending = false
    }
    function failed() {
      if (disposed) return
      cancel()
      bus.update({ error: () => t('settings.terminalUnavailable') })
      done.current()
      void bus.refresh()
    }
    const unsubscribe = bus.onFrame((frame) => {
      if (frame.type === 'login') wake()
    })
    let stream = bus.get().streamId
    const stop = bus.subscribe(() => {
      if (stream !== bus.get().streamId) {
        stream = bus.get().streamId
        wake()
      }
    })
    void run().catch(failed)
    return () => {
      disposed = true
      unsubscribe()
      stop()
      resizeObserver?.disconnect()
      cancel()
      terminal?.dispose()
    }
  }, [bus, target])
  return (
    <>
      <div
        className="acp-login"
        ref={host}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <Button size="sm" onClick={finish}>
        {t('settings.cancelLogin')}
      </Button>
    </>
  )
}
