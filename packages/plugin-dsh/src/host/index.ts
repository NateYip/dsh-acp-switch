import type { Host } from './dsh.js'
import type { Server } from 'node:http'
import { registerRpc } from './rpc.js'
import { registerLive } from './live.js'
import {
  Config,
  createPreferences,
  type PreferenceContext,
} from './preferences.js'
import { AcpError, problem, codeOf, messageOf, check } from '../shared/check.js'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Service } from '../core/service.js'
import { gateway } from '../infrastructure/gateway.js'

import { NativeBridge } from './bridge.js'
import { historyTools } from './history-tools.js'
import { openSessionHistory } from '../infrastructure/acp/session-history.js'
import pkg from '../../../../package.json' with { type: 'json' }
export { Config }
export const inject = [
  'connection',
  'webServer',
  'llm',
  'agents',
  'workingDirectory',
  'sessionController',
]
export function apply(ctx: Host & PreferenceContext, config = Config({})) {
  const preferences = createPreferences(ctx, config)
  const sync = () => preferences.get().syncSwitchContext
  const service = new Service(
    join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'acp-switch'),
    ctx.get?.('subprocess'),
    async () => (sync() ? openSessionHistory() : undefined),
  )
  service.logger.info('plugin', 'start', `dsh-acp-switch v${pkg.version}`, {
    version: pkg.version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  })
  service.setIdleReleaseMinutes(preferences.get().idleReleaseMinutes)
  const bridge = new NativeBridge(
    ctx,
    service,
    sync,
    () => preferences.get().shareToolDetails,
  )
  ctx.inject(['tools'], (scope) => {
    scope.tools.register(bridge.suggestions.tool())
    for (const tool of historyTools(bridge)) scope.tools.register(tool)
  })
  let server: Server | null | undefined, token: string | undefined
  const configured =
    process.env.EKO_GATEWAY_ENABLED != null || !!process.env.EKO_GATEWAY_TOKEN
  service.gatewayMode = configured ? 'environment' : 'off'
  function stop() {
    server?.close()
    server?.closeAllConnections()
    server = null
    token = undefined
    service.gatewayMode = 'off'
    service.gatewayStatus = { key: 'error.gatewayOff' }
  }
  async function control(action: string) {
    if (configured) throw problem('error.gatewayManaged')
    if (action === 'stop') {
      stop()
      return
    }
    if (action === 'copy' && server?.listening) return token
    if (action !== 'start' || server) throw problem('error.gatewayChanged')
    token = randomBytes(32).toString('base64url')
    server = gateway(
      service,
      {
        EKO_GATEWAY_TOKEN: token,
        EKO_GATEWAY_PORT: String(preferences.get().gatewayPort),
      },
      bridge,
    )
    check(server, 'error.gatewayStart')
    try {
      await once(server, 'listening')
      service.gatewayMode = 'local'
    } catch (e) {
      stop()
      throw problem('error.gatewayLocal', { name: String(codeOf(e)) })
    }
  }
  try {
    // A desktop installation should not silently expose an unauthenticated prompt endpoint.
    if (
      process.env.EKO_GATEWAY_ENABLED === 'true' ||
      process.env.EKO_GATEWAY_TOKEN
    )
      server = gateway(service, process.env, bridge)
  } catch (e) {
    service.gatewayStatus =
      e instanceof AcpError
        ? { key: e.key, ...e.params }
        : { text: messageOf(e) }
  }
  const live = registerLive(ctx, service.db)
  const disposeRpc = registerRpc(ctx, bridge, control, preferences, live.watch)
  ctx.effect(
    () => async () => {
      service.logger.info('plugin', 'stop', 'Shutting down plugin')
      live.dispose()
      disposeRpc()
      stop()
      await service.dispose()
    },
    'acp-switch: shutdown',
  )
}
