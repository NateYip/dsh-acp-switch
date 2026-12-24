import type { NativeBridge } from './bridge.js'

import type { Block, Step, StreamEvent, StreamOptions } from './dsh.js'
import type { Event, Publish, Answer } from '../shared/events.js'
import { problem, codeOf, formatMessage } from '../shared/check.js'
import { fromDSH } from './references.js'
import {
  startTurnChanges,
  type TurnChangeTracker,
} from '../infrastructure/workspace-changes.js'
// A private adapter keeps the native loop responsible for recording turns,
// streaming deltas and handling its own stop button. Never advertise these
// session-only routes as global user-selectable models.
export class Adapter {
  constructor(private bridge: NativeBridge) {}
  providerInfo(id: string) {
    return { id, name: 'ACP' }
  }
  providerRetryPolicy() {
    return undefined
  }
  imageRequestPricing() {
    return undefined
  }
  imageRequestTarget(
    _provider: string,
    _model: string,
    image: { width: number; height: number; bytes: number },
  ) {
    return {
      width: image.width,
      height: image.height,
      maxImageBytes: image.bytes,
      imageTargetBytes: image.bytes,
    }
  }
  async listModels() {
    return []
  }
  async resolveModel(provider: string, id: string) {
    return { provider, id, name: id, inputModalities: ['text', 'image'] }
  }
  async prepareCall(provider: string, id: string) {
    return {
      model: await this.resolveModel(provider, id),
      stream: (options: StreamOptions) => this.bridge.stream(options),
    }
  }
}

type Part = (Block & { message?: string | null }) | 'boundary'

// Tools are activity cards, not DSH tool requests. End the native block at
// their boundary even if ACP reuses the same message ID on both sides.
function nativePart(event: Event): Part | undefined {
  if (event.childId) return
  switch (event.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk':
      if (event.content.type !== 'text') return 'boundary'
      return {
        type:
          event.sessionUpdate === 'agent_message_chunk' ? 'text' : 'reasoning',
        text: event.content.text,
        message: event.messageId,
      }
    case 'tool_call':
    case 'tool_call_update':
    case 'plan':
    case 'plan_update':
    case 'plan_removed':
    case 'compaction_update':
    case 'compaction_summary_chunk':
    case 'session_message':
    case 'session_message_chunk':
      return 'boundary'
  }
}

// Publish is synchronous: it can't wait for a slow DSH reader. Link appends
// before publishing, so beyond the high water mark we only need two cursors.
// Replay raw events (not session/load snapshots) without re-recording activity.
function liveUpdates(bridge: NativeBridge, id: string) {
  type Range = { from: number; to: number }
  let pending: Range | undefined
  let sink!: ReadableStreamDefaultController<Part | Range>
  const flush = () => {
    if (pending) sink.enqueue(pending)
    pending = undefined
  }
  const reader = new ReadableStream<Part | Range>(
    {
      start(controller) {
        sink = controller
      },
      pull: flush,
    },
    { highWaterMark: 32 },
  ).getReader()
  return {
    write(part: Part, seq: number) {
      if (pending) pending.to = seq
      else if (sink.desiredSize === 0) pending = { from: seq, to: seq }
      else sink.enqueue(part)
    },
    close() {
      flush()
      sink.close()
    },
    abort(reason: unknown) {
      sink.error(reason)
    },
    async *read() {
      while (true) {
        const { done, value } = await reader.read()
        if (done) return
        if (value === 'boundary' || 'type' in value) {
          yield value
          continue
        }
        let after = value.from - 1
        while (after < value.to) {
          const page = bridge.db.events(id, after)
          if (!page.length) throw problem('error.missingSession')
          for (const event of page) {
            if (event.seq > value.to) throw problem('error.missingSession')
            after = event.seq
            const part = nativePart(event)
            if (part) yield part
            if (after === value.to) break
          }
        }
      }
    },
  }
}

export async function* streamStep(
  bridge: NativeBridge,
  session: string,
  step: Step,
): AsyncGenerator<StreamEvent> {
  const { row, signal, request, turn } = step
  const updates = liveUpdates(bridge, row.id)
  const toolEvents: Event[] = []
  let running = false
  const publish: Publish = (event, seq) => {
    const kind = event.sessionUpdate
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      toolEvents.push(event)
    }
    const part = nativePart(event)
    if (running && part) updates.write(part, seq)
    if (
      event.childId ||
      part === 'boundary' ||
      (kind === 'stop' && event.stopReason !== 'end_turn') ||
      [
        'subagent_update',
        'terminal',
        'notice',
        'usage_update',
        'cancelling',
      ].includes(kind)
    ) {
      bridge.db.recordActivity(row.id, event, seq, { session, turn })
    }
  }
  const cancel = () => {
    if (!running) return
    running = false
    updates.abort(signal.reason)
    bridge.service.cancel(row)
  }
  const close = () => {
    if (!running) return
    running = false
    updates.close()
  }
  let task: Promise<Answer> | undefined
  let delivered: Answer | undefined
  let failure: unknown
  let tracker: TurnChangeTracker | undefined
  let changesRecorded = false
  const recordChanges = async () => {
    if (changesRecorded || !tracker) return
    changesRecorded = true
    try {
      const changes = await tracker.finish(toolEvents)
      if (changes?.files.length) {
        const seq = bridge.db.append(row.id, changes)
        bridge.db.recordActivity(row.id, changes, seq, { session, turn })
      }
    } catch {
      // Never fail a turn because workspace change summarization failed.
    }
  }
  try {
    const input = await fromDSH(bridge.ctx, step.input, signal)
    if (!request) bridge.references.consume(session, row, input)
    signal.throwIfAborted()
    tracker = await startTurnChanges(row.cwd).catch(() => undefined)
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    running = true
    task = bridge.service.prompt(
      row.id,
      input,
      !!request,
      300000,
      publish,
      request?.requestId,
    )
    // Observe rejection immediately, but drain published deltas before
    // propagating the failure. A cancelled reader never waits on the agent.
    task.then(close, close)
    let hadText = false
    let index = -1,
      block: Block | undefined,
      message: string | null | undefined
    for await (const part of updates.read()) {
      signal.throwIfAborted()
      if (part !== 'boundary' && !part.text) continue
      if (
        block &&
        (part === 'boundary' ||
          block.type !== part.type ||
          message !== part.message)
      ) {
        yield { type: 'block-end', index, block }
        signal.throwIfAborted()
        block = undefined
      }
      if (part === 'boundary') continue
      const { type, text } = part
      if (!hadText && type === 'text' && text.trim()) hadText = true
      if (!block) {
        block = { type, text: '' }
        message = part.message
        yield { type: 'block-start', index: ++index, blockType: type }
        signal.throwIfAborted()
      }
      block.text += text
      yield {
        type: type === 'text' ? 'text-delta' : 'reasoning-delta',
        index,
        text,
      }
      signal.throwIfAborted()
    }
    signal.throwIfAborted()
    if (block) yield { type: 'block-end', index, block }
    signal.throwIfAborted()
    const result = await task
    signal.throwIfAborted()
    if (
      !hadText ||
      (block?.type !== 'text' && result.stopReason !== 'end_turn')
    ) {
      const text =
        result.stopReason === 'end_turn'
          ? formatMessage('error.turnEnd', {}, bridge.locale(session))
          : 'ACP · ' + result.stopReason
      yield { type: 'block-start', index: ++index, blockType: 'text' }
      signal.throwIfAborted()
      yield { type: 'text-delta', index, text }
      signal.throwIfAborted()
      yield { type: 'block-end', index, block: { type: 'text', text } }
    }
    signal.throwIfAborted()
    await recordChanges()
    signal.throwIfAborted()
    // Consumers may stop iterating at finish.
    delivered = result
    yield {
      type: 'finish',
      reason: {
        kind: result.stopReason === 'max_tokens' ? 'max-tokens' : 'stop',
      },
    }
  } catch (e) {
    delivered = undefined
    failure = e
    if (codeOf(e) === -32000) throw problem('error.signInAgain')
    throw e
  } finally {
    signal.removeEventListener('abort', cancel)
    if (task) {
      cancel()
      await recordChanges()
    } else await tracker?.dispose().catch(() => {})
    if (delivered && !signal.aborted) {
      request?.resolve(delivered)
    } else {
      request?.reject(
        failure ?? signal.reason ?? problem('error.gatewayIncomplete'),
      )
    }
  }
}
