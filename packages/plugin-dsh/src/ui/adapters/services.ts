import type { UiContext, UiService } from '../types.js'

// A Cordis proxy can throw on an undeclared property even with `?.`.
// Only plain contexts without a resolver expose these services directly.
export function uiService<K extends UiService>(ctx: UiContext, name: K) {
  return ctx.get ? ctx.get(name) : ctx[name]
}

export function sessionCwd(sessions: UiContext['sessions'], id: string) {
  // 0.4's live local directory already includes the original-project fallback.
  // Never use executionWorkingDirectory (possibly remote) or the workspace's
  // current main directory (only the starting point for *new* Sessions).
  const session = sessions.binding?.(id)?.session
  const live = session?.workingDirectory
    ? session.workingDirectory()
    : session?.projections.faceOf('workingDirectory').getSnapshot()
  if (typeof live === 'string') return live

  // 0.3 exposes live and catalog projections separately; 0.4 list rows
  // carry their own projected working directory. cwd is the original header.
  const list = sessions.list.getSnapshot()
  const projected = list.projectionsBySession?.[id]?.values?.workingDirectory
  if (typeof projected === 'string') return projected
  const row = Object.hasOwn(list.byId, id) ? list.byId[id] : undefined
  const listed = row?.projectionValues?.workingDirectory
  return typeof listed === 'string' ? listed : row?.cwd
}
