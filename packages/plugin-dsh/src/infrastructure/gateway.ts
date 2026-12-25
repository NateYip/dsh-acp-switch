import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getRequestListener } from '@hono/node-server'
import { AcpError, check } from '../shared/check.js'
import { gatewayQuery } from '../shared/schemas.js'
import type { Service } from '../core/service.js'
import type { Answer, Chat } from '../shared/events.js'

interface NativeGateway {
  active(cwd?: string): (Chat & { session: string })[]
  query(row: Chat & { session: string }, text: string): Promise<Answer>
}
export function gateway(
  service: Service,
  env: NodeJS.ProcessEnv = process.env,
  native?: NativeGateway,
) {
  if (env.EKO_GATEWAY_ENABLED === 'false') {
    service.gatewayStatus = { key: 'error.gatewayClosed' }
    return
  }
  const host = env.EKO_GATEWAY_HOST || '127.0.0.1'
  const port = Number(env.EKO_GATEWAY_PORT ?? 39100)
  const token = env.EKO_GATEWAY_TOKEN
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host)
  check(local || token?.trim(), 'error.gatewayToken')
  const available = (cwd?: string) =>
    native ? native.active(cwd) : service.db.list(cwd)
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.method === 'GET' && c.req.path === '/health')
      return c.json({ ok: true })
    const headers = c.req.raw.headers
    if (
      headers.has('origin') ||
      headers.has('sec-fetch-site') ||
      (local &&
        !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(
          headers.get('host') || '',
        ))
    )
      return c.json({ error: 'Forbidden' }, 403)
    if (token) {
      const actual = Buffer.from(headers.get('authorization') || ''),
        expected = Buffer.from('Bearer ' + token)
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      )
        return c.json({ error: 'Unauthorized' }, 401)
    }
    await next()
  })
  app.get('/v1/workspaces', (c) =>
    c.json({ workspaces: [...new Set(available().map((x) => x.cwd))] }),
  )
  app.post(
    '/v1/query',
    bodyLimit({
      maxSize: 1024 ** 2,
      onError: (c) => c.json({ error: 'Too large' }, 413),
    }),
    async (c) => {
      if (c.req.header('content-type')?.split(';')[0] !== 'application/json')
        return c.json({ error: 'Expected JSON' }, 415)
      const input = gatewayQuery.safeParse(
        await c.req.json<unknown>().catch(() => null),
      )
      if (!input.success) return c.json({ error: 'Invalid query' }, 400)
      const { query, workspacePath } = input.data
      const row = available(resolve(workspacePath))[0]
      if (!row) return c.json({ error: 'Unknown workspace' }, 404)
      if (service.busy.has(row.id)) return c.json({ error: 'Busy' }, 409)
      try {
        const { answer, conversationId, requestId } =
          native && 'session' in row && typeof row.session === 'string'
            ? await native.query({ ...row, session: row.session }, query)
            : await service.prompt(row.id, { text: query }, true)
        return c.json({ answer, conversationId, requestId })
      } catch (e) {
        const key = e instanceof AcpError ? e.key : undefined
        return c.json(
          { error: 'Agent request failed' },
          key === 'error.timeout'
            ? 504
            : key === 'error.busySession'
              ? 409
              : 502,
        )
      }
    },
  )
  app.notFound((c) => c.json({ error: 'Not found' }, 404))
  const http = createServer(
    getRequestListener(app.fetch, { overrideGlobalObjects: false }),
  )
  http.on('error', (e) => {
    service.gatewayStatus = {
      key: 'error.gatewayFailed',
      name: (e as NodeJS.ErrnoException).code,
    }
  })
  http.listen(port, host, () => {
    const address = http.address()
    if (address && typeof address !== 'string') {
      const name = host + ':' + address.port
      service.gatewayStatus = token
        ? { text: name + ' · Bearer' }
        : { key: 'error.gatewayNoToken', name }
    }
  })
  return http
}
