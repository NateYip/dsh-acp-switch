import type { Host } from './dsh.js'
import type { Server } from 'node:http'
import { registerRpc } from './rpc.js'
import { codeOf, messageOf, check } from '../shared/check.js'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Service } from '../core/service.js'
import { gateway } from '../infrastructure/gateway.js'

import { NativeBridge } from './bridge.js'
export const inject = [
  'connection',
  'webServer',
  'llm',
  'agents',
  'attachments',
  'workingDirectory',
  'sessionController',
  'agentDefaultModel',
  'tools',
]
export function apply(ctx: Host) {
  const service = new Service(
    join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'acp-switch'),
  )
  const bridge = new NativeBridge(ctx, service)
  ctx.tools.register(bridge.suggestions.tool())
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
    service.gateway = '未启用'
  }
  async function control(action: string) {
    if (configured) throw Error('网关由环境变量管理')
    if (action === 'stop') {
      stop()
      return
    }
    if (action === 'copy' && server?.listening) return token
    if (action !== 'start' || server) throw Error('网关状态已改变，请重试')
    token = randomBytes(32).toString('base64url')
    server = gateway(service, { EKO_GATEWAY_TOKEN: token }, bridge)
    check(server, '网关启动失败')
    try {
      await once(server, 'listening')
      service.gatewayMode = 'local'
    } catch (e) {
      stop()
      throw Error('无法启动本地网关 · ' + codeOf(e))
    }
  }
  try {
    // A desktop installation should not silently expose an unauthenticated prompt endpoint.
    if (
      process.env.EKO_GATEWAY_ENABLED === 'true' ||
      process.env.EKO_GATEWAY_TOKEN
    )
      server = gateway(service, process.env, bridge)
    else service.gateway = '未启用'
  } catch (e) {
    service.gateway = messageOf(e)
  }
  ctx.effect(
    () => async () => {
      stop()
      await service.dispose()
    },
    'acp-switch: shutdown',
  )
  registerRpc(ctx, bridge, control)
}
