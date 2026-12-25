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

function check(value: number, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new RangeError('Invalid history range')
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
    if (this.authorized() !== true) throw new Error('History access denied')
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
    const items: Item[] = []
    let id = after
    while (id < revision && items.length < limit) {
      const count = Math.min(
        32,
        revision - id,
        query ? 32 : limit - items.length,
      )
      const batch = this.source.read(id, count)
      if (!batch.length) throw new Error('History snapshot unavailable')
      for (const { speaker, text, detail } of batch) {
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
      items,
      next: id < revision ? id : undefined,
    }
  }

  read({ id, field = 'text', offset = 0, limit = 8192 }: Selection) {
    this.ensureAccess()
    check(id, 1, this.revision)
    check(limit, 1, 32768)
    if (field !== 'text' && field !== 'detail') throw new Error('Unknown field')
    const value = this.source.read(id - 1, 1)[0]?.[field]
    if (value === undefined) throw new Error('History field unavailable')
    check(offset, 0, value.length)
    if (splitsPair(value, offset))
      throw new RangeError('Invalid character boundary')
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
