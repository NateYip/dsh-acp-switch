import { randomUUID } from 'node:crypto'
import { ReadableStream } from 'node:stream/web'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { Storage } from '../infrastructure/storage/index.js'
import type { LiveFrame } from '../shared/events.js'
import type { Host } from './dsh.js'

// One EventSource per page. An owner menu read attaches its session before
// taking the snapshot, so a reconnect has no gap between history and live data.
export function registerLive(ctx: Host, db: Storage) {
  const shutdown = new AbortController()
  const sessions = new Map<string, Set<string>>()
  const app = new Hono<{ Bindings: { signal: AbortSignal } }>()
  app.get('*', (c) => {
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      const streamId = randomUUID()
      const watching = new Set<string>()
      sessions.set(streamId, watching)
      const signal = c.env.signal
      const abort = () => stream.abort()
      const frames = new ReadableStream<string>(
        {
          start(controller) {
            const send = (frame: LiveFrame) => {
              if (
                'session' in frame &&
                frame.session &&
                !watching.has(frame.session)
              )
                return
              // A slow consumer reconnects from its durable cursor. Never
              // queue an unbounded chain of writeSSE promises on the ACP loop.
              const data = JSON.stringify(frame)
              if (data.length > (controller.desiredSize ?? 0)) return abort()
              controller.enqueue(data)
            }
            stream.onAbort(() => {
              db.live.off('frame', send)
              sessions.delete(streamId)
              signal.removeEventListener('abort', abort)
              controller.close()
            })
            signal.addEventListener('abort', abort, { once: true })
            db.live.on('frame', send)
            if (signal.aborted) abort()
            else send({ type: 'ready', streamId })
          },
        },
        { highWaterMark: 1024 * 1024, size: (s) => s.length },
      )
      try {
        for await (const data of frames) {
          if (stream.aborted) break
          await stream.writeSSE({ data })
        }
      } finally {
        abort()
      }
    })
  })
  const unregister = ctx.webServer.register({
    kind: 'exact',
    path: '/api/acp-switch/stream',
    auth: 'required',
    async resource(request, peer) {
      if (peer?.principal.kind !== 'owner')
        return new Response(null, { status: 403 })
      if (request.method !== 'GET') return new Response(null, { status: 405 })
      const signal = AbortSignal.any([
        request.signal,
        peer.signal,
        shutdown.signal,
      ])
      return app.fetch(request, { signal })
    },
  })
  return {
    watch(streamId: string, session: string) {
      sessions.get(streamId)?.add(session)
    },
    dispose() {
      shutdown.abort()
      unregister()
    },
  }
}
