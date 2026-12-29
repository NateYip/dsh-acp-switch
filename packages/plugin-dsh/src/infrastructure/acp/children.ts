import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { SubagentUpdate } from '@agentclientprotocol/sdk'
import type { Child } from '../../shared/events.js'

type Directories = Pick<Child, 'cwd' | 'additionalDirectories'>

function patchDirectories(target: Directories, change: SubagentUpdate) {
  if (change.cwd !== undefined) target.cwd = change.cwd
  if (change.additionalDirectories !== undefined)
    target.additionalDirectories = change.additionalDirectories
}

// Ownership is established only by an announcement, never by message links,
// tool references, or a matching title. A connection has one ID namespace.
export class Children {
  private nodes = new Map<string, Child & { root: string }>()
  // Child retains recorded paths for display. Only live patches can change
  // workspace checks or the default cwd of a terminal (including descendants).
  private liveDirectories = new WeakMap<Child, Directories>()
  // Closing the parent releases the live state, not the identity on this link.
  private parents = new Map<string, string>()
  known(id: string) {
    return this.parents.has(id)
  }
  get(id: string) {
    return this.nodes.get(id)
  }
  root(id: string) {
    return this.get(id)?.root ?? id
  }
  list(root: string, fallbackAdditional: string[] = []) {
    return [...this.nodes.values()]
      .filter((c) => c.root === root)
      .map((c) => ({
        ...c,
        effectiveAdditionalDirectories: this.additionalDirectories(
          c.id,
          fallbackAdditional,
        ),
      }))
  }
  cwd(id: string, fallback: string) {
    let child = this.get(id)
    while (child) {
      const cwd = this.liveDirectories.get(child)?.cwd
      if (cwd) return cwd
      child = this.get(child.parent)
    }
    return fallback
  }
  additionalDirectories(id: string, fallback: string[]) {
    let child = this.get(id)
    while (child) {
      const directories = this.liveDirectories.get(child)?.additionalDirectories
      if (directories != null) return directories
      child = this.get(child.parent)
    }
    return fallback
  }
  roots(id: string, fallbackCwd: string, fallbackAdditional: string[]) {
    return [
      this.cwd(id, fallbackCwd),
      ...this.additionalDirectories(id, fallbackAdditional),
    ]
  }
  patch(parent: string, change: SubagentUpdate, history: boolean) {
    const id = change.sessionId
    const node = this.get(id)
    if (
      !id ||
      (this.known(id) && this.parents.get(id) !== parent) ||
      this.root(parent) === id ||
      (change.cwd != null && !isAbsolute(change.cwd)) ||
      change.additionalDirectories?.some((p) => !isAbsolute(p))
    )
      return
    const child: Child & { root: string } = node ?? {
      id,
      parent,
      root: this.root(parent),
    }
    if (change.title !== undefined) child.title = change.title
    if (change.description !== undefined) child.description = change.description
    patchDirectories(child, change)
    // Replayed state and capabilities can never authorize live operations.
    if (!history) {
      const paths = this.liveDirectories.get(child) ?? {}
      patchDirectories(paths, change)
      this.liveDirectories.set(child, paths)
      if (change.capabilities !== undefined)
        child.cancelKey = change.capabilities?.cancel ? randomUUID() : undefined
      if (change.state !== undefined) {
        const state = change.state
        child.state = state?.state
        child.reason =
          state?.state === 'idle' && typeof state.stopReason === 'string'
            ? state.stopReason
            : undefined
        const err =
          state?.state === 'idle' &&
          state.stopReason === 'error' &&
          'error' in state &&
          state.error &&
          typeof state.error === 'object'
            ? (state.error as { code?: unknown; message?: unknown })
            : null
        child.error =
          typeof err?.code === 'number' && typeof err.message === 'string'
            ? { code: err.code, message: err.message }
            : undefined
        if (child.state !== 'running' && child.state !== 'requires_action') {
          child.cancelling = false
          if (child.cancelKey) child.cancelKey = randomUUID()
        }
      }
    }
    this.parents.set(id, parent)
    this.nodes.set(id, child)
    return child
  }
  hasActive() {
    for (const child of this.nodes.values())
      if (child.state === 'running' || child.state === 'requires_action')
        return true
    return false
  }
  clear(root: string) {
    for (const child of this.list(root)) this.nodes.delete(child.id)
  }
}
