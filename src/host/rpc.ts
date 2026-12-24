import type { Host } from './dsh.js'
import type { NativeBridge } from './bridge.js'
import { AcpError, check, codeOf, problem } from '../shared/check.js'
import type { PreferenceStore } from './preferences.js'
import { parseCall, type Payload } from '../shared/contracts.js'
import { ZodError } from 'zod'
import { Updates } from './updates.js'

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
        let value: unknown
        if (call[0] === 'updates') {
          updates ??= new Updates(
            bridge.service.db.dir,
            () => ctx.get?.('pluginManager'),
            () => bridge.busy,
          )
          value = await updates.run(call[1])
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
        return { ok: true, value: JSON.parse(JSON.stringify(value ?? null)) }
      } catch (e) {
        const code = codeOf(e)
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
