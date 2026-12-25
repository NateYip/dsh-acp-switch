import type { HistorySource } from './index.js'

export interface Page {
  after?: number
  limit?: number
  /** Pin pagination across host-authorized refreshes of the same append-only source. */
  revision?: number
}

export interface Selection {
  id: number
  field?: 'text' | 'detail'
  offset?: number
  limit?: number
}

interface Item {
  id: number
  speaker: string
  hasDetail: boolean
  match?: { field: 'text' | 'detail'; offset: number }
}

const messages = {
  DETAIL_SHARING_DISABLED:
    'Tool detail sharing is off. Outputs are hidden, not necessarily missing. Ask the user to enable tool detail sharing in settings and retry in a new turn.',
  NO_DETAIL:
    'This record has no readable detail. Check other updates for the same tool call with acp_history_list and select a record with hasDetail=true.',
  HISTORY_ACCESS_DENIED:
    'History access denied. Only the active, authorized session can read history. Check context sync and the current session.',
  HISTORY_INACTIVE:
    'No active history grant for this turn. Check context sync and retry from the current session in a new turn.',
  HISTORY_SYNC_DISABLED:
    'Context sync is off. Ask the user to enable it in settings before querying history.',
  INVALID_HISTORY_RANGE:
    'Invalid history ID, page or offset. List the current records and use the returned IDs and pagination cursors.',
  HISTORY_UNAVAILABLE:
    'History snapshot unavailable. Refresh the history list and retry.',
}

export class HistoryError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(`${code}: ${messages[code]}`)
  }
}

// Only known, fixed messages may cross a tool boundary. Never echo provider errors.
export function historyErrorText(error: unknown) {
  const code =
    error instanceof HistoryError ? error.code : 'HISTORY_UNAVAILABLE'
  return `${code}: ${messages[code]}`
}

function check(value: number, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new HistoryError('INVALID_HISTORY_RANGE')
}

// Cursors are UTF-16 offsets, but a page must never split a surrogate pair.
function splitsPair(text: string, offset: number) {
  return (text.codePointAt(offset - 1) ?? 0) > 0xffff
}

/** One append-only scope, one fixed upper bound, one revocable host grant. */
export class History {
  readonly revision: number

  constructor(
    private readonly source: HistorySource,
    private readonly authorized: () => boolean,
  ) {
    this.ensureAccess()
    this.revision = source.revision()
  }

  private ensureAccess() {
    if (this.authorized() !== true)
      throw new HistoryError('HISTORY_ACCESS_DENIED')
  }

  list(page: Page = {}) {
    return this.scan(page)
  }

  search(query: string, page: Page = {}) {
    if (!query) throw new Error('Missing search query')
    return this.scan(page, query)
  }

  private scan(
    { after = 0, limit = 20, revision = this.revision }: Page,
    query?: string,
  ) {
    this.ensureAccess()
    check(revision, 0, this.revision)
    check(after, 0, revision)
    check(limit, 1, 100)
    const detailsEnabled = this.source.detailsEnabled
    const items: Item[] = []
    let id = after
    while (id < revision && items.length < limit) {
      const count = Math.min(
        32,
        revision - id,
        query ? 32 : limit - items.length,
      )
      const batch = this.source.read(id, count)
      if (!batch.length) throw new HistoryError('HISTORY_UNAVAILABLE')
      for (const entry of batch) {
        const { speaker, text } = entry
        const detail = detailsEnabled === false ? undefined : entry.detail
        id++
        const item: Item = { id, speaker, hasDetail: detail !== undefined }
        if (query) {
          const offset = text.indexOf(query)
          if (offset >= 0) item.match = { field: 'text', offset }
          else {
            const at = detail?.indexOf(query) ?? -1
            if (at < 0) continue
            item.match = { field: 'detail', offset: at }
          }
        }
        items.push(item)
        if (items.length === limit) break
      }
    }
    return {
      revision,
      ...(detailsEnabled !== undefined ? { detailsEnabled } : {}),
      ...(detailsEnabled === false
        ? { detailHint: messages.DETAIL_SHARING_DISABLED }
        : {}),
      items,
      next: id < revision ? id : undefined,
    }
  }

  read({ id, field = 'text', offset = 0, limit = 8192 }: Selection) {
    this.ensureAccess()
    check(id, 1, this.revision)
    check(limit, 1, 32768)
    if (field !== 'text' && field !== 'detail') throw new Error('Unknown field')
    if (field === 'detail' && this.source.detailsEnabled === false)
      throw new HistoryError('DETAIL_SHARING_DISABLED')
    const entry = this.source.read(id - 1, 1)[0]
    if (!entry) throw new HistoryError('HISTORY_UNAVAILABLE')
    const value = entry[field]
    if (value === undefined) throw new HistoryError('NO_DETAIL')
    check(offset, 0, value.length)
    if (splitsPair(value, offset))
      throw new HistoryError('INVALID_HISTORY_RANGE')
    let end = Math.min(offset + limit, value.length)
    if (splitsPair(value, end)) end++
    return {
      id,
      field,
      offset,
      text: value.slice(offset, end),
      next: end < value.length ? end : undefined,
    }
  }
}
