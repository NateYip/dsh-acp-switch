import type { Host } from './dsh.js'
import type { NativeBridge } from './bridge.js'
import { codeOf, messageOf } from '../shared/check.js'
import { parseCall, type Payload } from '../shared/contracts.js'
import { ZodError } from 'zod'

export function registerRpc(
  ctx: Host,
  bridge: NativeBridge,
  control: (
    action: Payload<'gateway'>['action'],
  ) => Promise<string | undefined>,
) {
  ctx.connection.rpc.handle(
    '/acp-switch',
    async (method, data, signal, peer) => {
      if (peer?.principal?.kind !== 'owner')
        return {
          ok: false,
          error: { code: 'acp/forbidden', message: '仅限所有者', details: {} },
        }
      try {
        signal.throwIfAborted()
        const call = parseCall(method, data)
        const value =
          call[0] === 'gateway'
            ? await control(call[1].action)
            : await bridge.execute(call, signal)
        return { ok: true, value: JSON.parse(JSON.stringify(value ?? null)) }
      } catch (e) {
        const code = codeOf(e)
        const message =
          method === 'secret'
            ? '钥匙串操作失败'
            : code === -32000
              ? '请先完成 Agent 登录'
              : code === -32800
                ? 'Agent 请求超时或已取消'
                : typeof code === 'number' && code < 0
                  ? 'Agent 请求失败 (' + code + ')'
                  : e instanceof ZodError
                    ? '参数格式不正确'
                    : messageOf(e)
        return { ok: false, error: { code: 'acp/error', message, details: {} } }
      }
    },
  )
}
