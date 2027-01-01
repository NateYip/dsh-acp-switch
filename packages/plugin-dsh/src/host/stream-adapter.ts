import type { NativeBridge } from './bridge.js'

import type {
  Block,
  HistoryMessage,
  Step,
  StreamEvent,
  StreamOptions,
} from './dsh.js'
import type { Event, Publish, Answer } from '../shared/events.js'
import { problem, codeOf, formatMessage } from '../shared/check.js'
import { fromDSH } from './references.js'
import { localRoot, provider as acpProvider } from './session-binding.js'
import { nativeTurn } from './native-interactions.js'
import {
  buildWatermark,
  makeAssistantEntry,
  planHandoff,
} from './context-handoff.js'
import {
  startTurnChanges,
  type TurnChangeTracker,
} from '../infrastructure/workspace-changes.js'
// ACP agents own their conversation history and context compaction; DSH never
// replays its full transcript to ACP, and ACP does not negotiate a context
// window before the first prompt (usage_update.size is optional and runtime-
// only). Advertise a pass-through window in resolveModel so DSH's
// compaction-basic model-switch check neither fails nor compacts DSH history
// on behalf of ACP, while omitting context in prepareCall so DSH's ContextMeter
// never displays a fabricated capacity against DSH's local token count.
const ACP_PASS_THROUGH_CONTEXT_WINDOW = 10_000_000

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
  private inputModalities(
    provider: string,
    id: string,
  ): readonly ('text' | 'image')[] | undefined {
    if (provider !== acpProvider) return undefined
    // SessionBinding.route uses the display name, not the ACP agent ID.
    // DSH supplies no session ID here. For indistinguishable live routes,
    // advertise only what every connected agent/workspace pair supports, and
    // leave modalities undisclosed when no live link has handshaken yet so
    // DSH does not reject images before a standby/idle link reconnects.
    const agents = new Set(
      this.bridge.db.agents
        .filter((agent) => id === 'ACP · ' + agent.name)
        .map((agent) => agent.id),
    )
    if (!agents.size) return undefined
    const matches = this.bridge.active().filter((row) => agents.has(row.agent))
    const live = matches.filter((row) => this.bridge.ctx.agents.get(row.session))
    const routes = live.length ? live : matches
    const connected = routes.flatMap(({ agent, cwd }) => {
      const link = this.bridge.service.link(agent, cwd, false)
      return link && !link.closed && link.info ? [link] : []
    })
    if (!connected.length) return undefined
    return connected.every(
      (link) => link.caps.promptCapabilities?.image === true,
    )
      ? (['text', 'image'] as const)
      : (['text'] as const)
  }
  private model(provider: string, id: string) {
    const inputModalities = this.inputModalities(provider, id)
    return {
      provider,
      id,
      name: id,
      ...(inputModalities === undefined ? {} : { inputModalities }),
    }
  }
  async resolveModel(provider: string, id: string) {
    return {
      ...this.model(provider, id),
      context: { contextWindow: ACP_PASS_THROUGH_CONTEXT_WINDOW },
    }
  }
  async prepareCall(provider: string, id: string) {
    return {
      model: this.model(provider, id),
      stream: (options: StreamOptions) => this.bridge.stream(options),
    }
  }
}

export async function* streamStep(
  bridge: NativeBridge,
  session: string,
  step: Step,
  history?: readonly HistoryMessage[],
): AsyncGenerator<StreamEvent> {
  const startedAt = Date.now()
  const { row, signal, request, turn } = step
  const ownModel = 'ACP · ' + bridge.service.db.agent(row.agent).name
  const sync = bridge.syncSwitchContext()
  const details = sync && bridge.shareToolDetails()
  const owner = bridge.ctx.agents.get(session)
  const inputId = sync && step.input.at(-1)?.id
  const activitySeqs: number[] = []
  const handoff = planHandoff({
    messages: history,
    currentInputCount: step.input.length,
    currentInputIds: step.input.flatMap((message) =>
      message.id ? [message.id] : [],
    ),
    mark: bridge.db.handoff(session, row.id),
    enabled: sync,
    details,
    activity: (id) => bridge.db.handoffActivity(session, id, row.cwd),
  })
  const version = sync && bridge.db.handoffVersion(session, row.cwd)
  const visibleIds = handoff.all.flatMap((entry) =>
    entry.id ? [entry.id] : [],
  )
  const authorized = () => {
    if (
      !owner ||
      signal.aborted ||
      owner.session.header?.origin === 'subagent' ||
      bridge.ctx.agents.get(session) !== owner ||
      bridge.current(session)?.id !== row.id ||
      !bridge.syncSwitchContext() ||
      (details && !bridge.shareToolDetails()) ||
      localRoot(bridge.ctx, owner) !== row.cwd ||
      bridge.db.handoffVersion(session, row.cwd) !== version
    )
      return false
    const visible = owner.session.deriveMessages?.()
    if (!visible) return true
    const ids = new Set(visible.map((message) => message.id))
    return visibleIds.every((id) => ids.has(id))
  }
  const deliveredTexts: string[] = []
  type Chunk = Block & { message?: string | null; seq: number }
  const seenTools = new Set<string>()
  const toolEvents: Event[] = []
  let trailing: Chunk[] = []
  let hadText = false
  let running = false
  const publish: Publish = (event, seq) => {
    const kind = event.sessionUpdate
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      toolEvents.push(event)
    }
    if (event.childId) {
      bridge.db.recordActivity(row.id, event, seq, { session, turn })
      return
    }
    if (
      inputId &&
      (kind === 'tool_call' ||
        kind === 'tool_call_update' ||
        kind === 'terminal' ||
        kind === 'plan' ||
        kind === 'plan_update' ||
        kind === 'plan_removed' ||
        kind === 'compaction_update' ||
        kind === 'agent_message_chunk')
    ) {
      activitySeqs.push(seq)
    }
    if (kind === 'stop' && event.stopReason === 'end_turn') return
    if (
      (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') &&
      event.content.type === 'text'
    ) {
      if (kind === 'agent_message_chunk' && event.content.text.trim())
        hadText = true
      bridge.db.recordActivity(row.id, event, seq, { session, turn })
      trailing.push({
        type: kind === 'agent_message_chunk' ? 'text' : 'reasoning',
        text: event.content.text,
        message: event.messageId,
        seq,
      })
      return
    }
    if (
      [
        'tool_call',
        'tool_call_update',
        'plan',
        'plan_update',
        'plan_removed',
        'compaction_update',
        'compaction_summary_chunk',
        'session_message',
        'session_message_chunk',
        'subagent_update',
        'terminal',
        'notice',
        'agent_message_chunk',
        'usage_update',
        'cancelling',
        'stop',
        'agent_thought_chunk',
      ].includes(kind)
    ) {
      bridge.db.recordActivity(row.id, event, seq, { session, turn })
      if (kind === 'tool_call' || kind === 'tool_call_update') {
        if (!seenTools.has(event.toolCallId)) {
          seenTools.add(event.toolCallId)
          trailing = []
        }
      } else if (
        kind === 'plan' ||
        kind === 'plan_update' ||
        kind === 'compaction_update' ||
        kind === 'compaction_summary_chunk' ||
        kind === 'session_message' ||
        kind === 'session_message_chunk' ||
        kind === 'agent_message_chunk' ||
        kind === 'agent_thought_chunk'
      ) {
        trailing = []
      }
    }
  }
  const cancel = () => {
    if (!running) return
    running = false
    bridge.service.cancel(row)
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
        if (inputId) activitySeqs.push(seq)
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
    running = true
    const pending = bridge.service.prompt(
      row.id,
      input,
      !!request,
      300000,
      publish,
      request?.requestId,
      sync && handoff.timeline.length
        ? {
            session,
            detailsEnabled: details,
            timeline: handoff.timeline,
            authorized,
            render: handoff.render,
          }
        : undefined,
      owner
        ? nativeTurn(
            bridge.ctx,
            owner,
            signal,
            () =>
              bridge.current(session)?.id === row.id &&
              localRoot(bridge.ctx, owner) === row.cwd,
            bridge.locale(session) === 'en',
          )
        : undefined,
    )
    task = pending
    // Observe late rejection after an abort or early return without waiting
    // on an unresponsive agent to acknowledge cancellation.
    pending.catch(() => {})
    const result = await new Promise<Answer>((resolve, reject) => {
      const onAbort = () => {
        cancel()
        reject(signal.reason)
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      pending.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          running = false
          resolve(value)
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          running = false
          reject(error)
        },
      )
    })
    signal.throwIfAborted()
    let index = -1,
      block: Block | undefined,
      message: string | null | undefined
    for (const part of trailing) {
      signal.throwIfAborted()
      if (!part.text) continue
      if (block && (block.type !== part.type || message !== part.message)) {
        if (block.type === 'text') deliveredTexts.push(block.text)
        yield { type: 'block-end', index, block }
        signal.throwIfAborted()
        block = undefined
      }
      if (!block) {
        block = { type: part.type, text: '' }
        message = part.message
        yield { type: 'block-start', index: ++index, blockType: part.type }
        signal.throwIfAborted()
      }
      block.text += part.text
      yield {
        type: part.type === 'text' ? 'text-delta' : 'reasoning-delta',
        index,
        text: part.text,
      }
      signal.throwIfAborted()
    }
    signal.throwIfAborted()
    if (block) {
      if (block.type === 'text') deliveredTexts.push(block.text)
      yield { type: 'block-end', index, block }
    }
    signal.throwIfAborted()
    if (
      (!block || block.type === 'reasoning') &&
      (!hadText || result.stopReason !== 'end_turn')
    ) {
      const text =
        result.stopReason === 'end_turn'
          ? formatMessage('error.turnEnd', {}, bridge.locale(session))
          : 'ACP · ' + result.stopReason
      yield { type: 'block-start', index: ++index, blockType: 'text' }
      signal.throwIfAborted()
      yield { type: 'text-delta', index, text }
      signal.throwIfAborted()
      deliveredTexts.push(text)
      yield { type: 'block-end', index, block: { type: 'text', text } }
    }
    signal.throwIfAborted()
    await recordChanges()
    signal.throwIfAborted()
    // Keep the timeline copy through the last block. Consumers may stop
    // iterating at finish rather than requesting another event.
    delivered = result
    bridge.service.logger.info('stream', 'completed', undefined, {
      agent: bridge.service.db.agent(row.agent).name,
      stopReason: result.stopReason,
      durationMs: Date.now() - startedAt,
    })
    yield {
      type: 'finish',
      reason: {
        kind: result.stopReason === 'max_tokens' ? 'max-tokens' : 'stop',
      },
    }
  } catch (e) {
    delivered = undefined
    failure = e
    bridge.service.logger.error(
      'stream',
      'failed',
      e instanceof Error ? e.message : String(e),
      {
        agent: bridge.service.db.agent(row.agent).name,
        code: codeOf(e),
        durationMs: Date.now() - startedAt,
      },
    )
    if (codeOf(e) === -32000) throw problem('error.signInAgain')
    throw e
  } finally {
    if (task) {
      cancel()
      await recordChanges()
    } else await tracker?.dispose().catch(() => {})
    if (delivered && !signal.aborted) {
      request?.resolve(delivered)
      if (trailing.length)
        bridge.db.trimTurnActivity(
          session,
          turn,
          trailing.map((part) => part.seq),
        )
      if (history?.length && delivered.stopReason === 'end_turn') {
        if (inputId && bridge.syncSwitchContext()) {
          bridge.db.linkHandoffActivity(
            session,
            inputId,
            ownModel,
            activitySeqs,
          )
        }
        const reply = makeAssistantEntry(ownModel, deliveredTexts)
        const nextTranscript = reply ? [...handoff.all, reply] : handoff.all
        bridge.db.setHandoff(session, row.id, {
          ...buildWatermark(nextTranscript, turn),
          startInput: handoff.startInput,
        })
      }
    } else {
      request?.reject(
        failure ?? signal.reason ?? problem('error.gatewayIncomplete'),
      )
    }
  }
}
