import { buildIssueUrl, formatEntries } from '@acp-switch/log'
import { homedir } from 'node:os'
import pkg from '../../../../package.json' with { type: 'json' }
import type { Host } from './dsh.js'
import type { NativeBridge } from './bridge.js'
import { AcpError, check, codeOf, problem } from '../shared/check.js'
import type { PreferenceStore } from './preferences.js'
import { parseCall, type Payload } from '../shared/contracts.js'
import { ZodError } from 'zod'
import { Updates } from './updates.js'

const issueRepository = 'https://github.com/NateYip/dsh-acp-switch'

function displayPath(file: string | undefined) {
  if (!file) return null
  const home = homedir()
  return home && home !== '/' && file.startsWith(home)
    ? '~' + file.slice(home.length)
    : file
}

function failure(e: Error) {
  return {
    ok: false as const,
    error:
      e instanceof AcpError
        ? { code: e.code, message: e.message, details: e.params }
        : { code: 'acp/error', message: e.message, details: {} },
  }
}

export function registerRpc(
  ctx: Host,
  bridge: NativeBridge,
  control: (
    action: Payload<'gateway'>['action'],
  ) => Promise<string | undefined>,
  preferences: PreferenceStore,
  watch?: (streamId: string, session: string) => void,
) {
  let updates: Updates | undefined
  ctx.connection.rpc.handle(
    '/acp-switch',
    async (method, data, signal, peer) => {
      if (peer?.principal?.kind !== 'owner')
        return failure(problem('error.forbidden'))
      try {
        signal.throwIfAborted()
        const call = parseCall(method, data)
        if (call[0] === 'menu' && call[1].streamId)
          watch?.(call[1].streamId, call[1].session)
        let value: unknown
        if (call[0] === 'updates') {
          updates ??= new Updates(
            bridge.service.db.dir,
            () => ctx.get?.('pluginManager'),
            () => bridge.busy,
          )
          value = await updates.run(call[1])
        } else if (call[0] === 'diagnostics') {
          const { logger } = bridge.service
          if (call[1].action === 'clear') logger.clear()
          const entries = [...logger.entries(call[1].limit)]
          const environment = {
            plugin: `dsh-acp-switch v${pkg.version}`,
            node: process.version,
            os: `${process.platform} (${process.arch})`,
            agents:
              bridge.service.db.agents.map((a) => a.name).join(', ') ||
              '(none)',
          }
          const header = Object.entries(environment)
            .map(([key, val]) => `${key}: ${val}`)
            .join('\n')
          const formatted = formatEntries(entries)
          value = {
            file: displayPath(logger.file),
            maxEntries: logger.maxEntries,
            count: entries.length,
            entries,
            text: formatted ? `${header}\n\n${formatted}` : header,
            issueUrl: buildIssueUrl({
              repository: issueRepository,
              title: '[Bug]: ',
              environment,
              entries,
              locale: call[1].locale ?? 'zh',
            }),
          }
        } else if (call[0] === 'settings') {
          const { service } = bridge
          const status = service.gatewayStatus
          value = {
            agents: service.db.agents,
            preferences: preferences.get(),
            gateway: service.gateway,
            gatewayKey: status.key,
            gatewayName: status.key ? status.name : undefined,
            gatewayMode: service.gatewayMode,
          }
        } else if (call[0] === 'savePreferences') {
          const { next, previous } = call[1]
          if (next.defaultAgent) bridge.db.agent(next.defaultAgent)
          await preferences.save(next, previous)
          if (
            !next.syncSwitchContext ||
            (previous.shareToolDetails && !next.shareToolDetails)
          )
            bridge.service.revokeHistory()
          bridge.service.setIdleReleaseMinutes(next.idleReleaseMinutes)
        } else if (call[0] === 'gateway') {
          value = await control(call[1].action)
        } else {
          if (call[0] === 'removeAgent')
            check(
              call[1].agent !== preferences.get().defaultAgent,
              'error.defaultAgent',
            )
          value = await bridge.execute(call, signal)
          if (call[0] === 'menu')
            value = { ...(value as object), preferences: preferences.get() }
        }
        switch (call[0]) {
          case 'add':
          case 'addPreset':
          case 'editAgent':
          case 'removeAgent':
          case 'secret':
          case 'savePreferences':
          case 'gateway':
          case 'connect':
          case 'login':
          case 'logout':
          case 'rename':
          case 'forget':
          case 'delete':
          case 'close':
          case 'new':
          case 'open':
            bridge.db.changed()
            break
          case 'bind':
          case 'reconnect':
          case 'reset':
          case 'config':
          case 'dismiss':
          case 'dismissNotice':
          case 'cancelChild':
            bridge.db.changed(call[1].session)
        }
        return { ok: true, value: JSON.parse(JSON.stringify(value ?? null)) }
      } catch (e) {
        const code = codeOf(e)
        bridge.service.logger.error(
          'rpc',
          'error',
          e instanceof Error ? e.message : String(e),
          { method, code },
        )
        if (code === 'acp/keychainUnavailable')
          return failure(problem('error.keychainUnavailable'))
        if (method === 'secret') return failure(problem('error.keychain'))
        if (method === 'loginIO')
          return failure(problem('error.terminalUnavailable'))
        if (code === -32000) return failure(problem('error.loginRequired'))
        if (code === -32800) return failure(problem('error.agentTimeout'))
        if (typeof code === 'number' && code < 0)
          return failure(problem('error.agentRequest', { name: String(code) }))
        if (e instanceof ZodError) return failure(problem('error.params'))
        return failure(e instanceof Error ? e : problem('error.unknown'))
      }
    },
  )
  return () => updates?.dispose()
}
