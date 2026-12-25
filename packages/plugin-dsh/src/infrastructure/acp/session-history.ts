import { openHistoryBridge } from '@acp-switch/core/bridge'
import type { Entry, HistorySource } from '@acp-switch/core'
import type { AcpTarget } from '@acp-switch/core/acp'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { searchPaths } from '../discovery.js'

export interface HistoryGrant {
  session: string
  detailsEnabled: boolean
  timeline: readonly Entry[]
  authorized(): boolean
  render(revision?: number): string | undefined
}

export type HistoryFactory = () => Promise<SessionHistory | undefined>

async function relayNode() {
  if (!process.versions.electron) return process.execPath
  const name = process.platform === 'win32' ? 'node.exe' : 'node'
  for (const dir of await searchPaths()) {
    const path = join(dir, name)
    if (
      await access(path, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return path
  }
  throw new Error('No Node runtime for history relay')
}

// Keep only a fingerprint between prompts. A host rewrite must never make an
// old numeric reference point at a different record in the same live session.
function digest(entries: readonly Entry[], count: number) {
  const hash = createHash('sha256')
  for (let i = 0; i < count; i++) {
    const entry = entries[i]
    // Details can be hidden or revealed by policy without changing the
    // identity of the message. Never retain the old details after end().
    hash.update(
      JSON.stringify([
        'id' in entry ? entry.id : null,
        entry.speaker,
        entry.text,
      ]),
    )
  }
  return hash.digest('hex')
}

export async function openSessionHistory() {
  let grant: HistoryGrant | undefined
  let previous: { session: string; count: number; digest: string } | undefined
  let target: AcpTarget
  let closed = false
  const source: HistorySource = {
    get detailsEnabled() {
      return grant?.detailsEnabled ?? false
    },
    revision: () => grant?.timeline.length ?? 0,
    read: (after, limit) => grant?.timeline.slice(after, after + limit) ?? [],
  }
  const bridge = await openHistoryBridge(source, () => !closed, {
    node: await relayNode(),
    active: () => {
      if (grant?.authorized()) return true
      grant = undefined
      return false
    },
  })
  return {
    server: bridge.server,
    bind(value: AcpTarget) {
      bridge.bind(value)
      target = value
    },
    begin(next: HistoryGrant) {
      if (closed || grant) throw new Error('History session unavailable')
      const { session, timeline } = next
      if (
        previous &&
        (previous.session !== session ||
          previous.count > timeline.length ||
          previous.digest !== digest(timeline, previous.count))
      ) {
        // Compaction or branch change: inline only the
        // current authorized delta until a new ACP connection is bound.
        return undefined
      }
      grant = next
      previous = {
        session,
        count: timeline.length,
        digest: digest(timeline, timeline.length),
      }
      return bridge.revisionFor(target, source)
    },
    end() {
      grant = undefined
    },
    close() {
      closed = true
      grant = undefined
      return bridge.close()
    },
  }
}

export type SessionHistory = Awaited<ReturnType<typeof openSessionHistory>>
