import { randomUUID } from 'node:crypto'
import { problem, check } from '../shared/check.js'

import { lookup } from 'mime-types'
import { basename, isAbsolute, sep, extname } from 'node:path'
import { homedir } from 'node:os'
import { realpath, stat } from 'node:fs/promises'
import type { Reference } from '../shared/schemas.js'
import type { Call } from '../shared/contracts.js'
import type { Binding, Chat } from '../shared/events.js'
import type { Host, Message } from './dsh.js'
import { complete, limits } from '../core/content.js'

type Registered = Reference & { expires: number; chat: string }
const supportedImages = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])
// Keep the original audio interpretations for container formats with ambiguous MIME types.
const audio: Record<string, string> = {
  '.m4a': 'audio/mp4',
  '.opus': 'audio/ogg',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
}
const textual =
  /^(text\/|application\/(?:[\w.-]+\+)?(?:json|xml|javascript|yaml|toml|x-sh|x-httpd-php)$|image\/svg\+xml$)/
export function fileRef(
  path: string,
  name = basename(path),
): Omit<Reference, 'token'> & { path: string } {
  const ext = extname(name).toLowerCase()
  const mime = audio[ext] || lookup(name) || undefined
  const kind =
    mime && supportedImages.has(mime)
      ? 'image'
      : mime?.startsWith('audio/')
        ? 'audio'
        : /\.(?:sqlite|so|dylib|bin)$/i.test(name) ||
            (mime &&
              !textual.test(mime) &&
              !/\.(?:ts|tsx|jsx|mjs|cjs|mts|cts|mdx|rs|py|go|java|sh)$/i.test(
                name,
              ))
          ? 'binary'
          : 'text'
  return {
    name,
    path,
    kind,
    mime: kind === 'text' && mime && !textual.test(mime) ? undefined : mime,
  }
}
// Only admit the actual user input of this step. DSH's derived history also
// contains its own system prompt, previous agents' replies and tool output.
export async function fromDSH(
  ctx: Host,
  messages: Message[],
  signal: AbortSignal,
) {
  const refs: Reference[] = []
  let text = ''
  for (const message of messages) {
    if (text) text += '\n'
    for (const block of message.content) {
      signal?.throwIfAborted()
      if (block.type === 'text') {
        text += block.text
        continue
      }
      const ref = block.attachment
      check(ref, 'error.content')
      const attachments = ctx.get?.('attachments')
      const name = ref.name || 'image',
        token = '@[' + name + ' · ' + randomUUID() + ']'
      if (block.type === 'image') {
        check(ref.bytes <= limits.image, 'error.imageSize')
        check(
          typeof attachments?.readImage === 'function',
          'error.dshAttachment',
        )
        const { data } = await attachments.readImage(ref, signal)
        refs.push({
          token,
          name,
          kind: 'image',
          mime: ref.mediaType,
          data: Buffer.from(data).toString('base64'),
        })
      } else if (block.type === 'file') {
        const path = attachments?.fileHostPath?.(ref)
        check(path, 'error.noLocalPath')
        refs.push({ token, ...fileRef(path, name) })
      } else throw problem('error.dshAttachment')
      text += token
    }
  }
  return { text, refs }
}

export class References {
  private references = new Map<string, Registered[]>()
  clear(session: string) {
    this.references.delete(session)
  }
  async files(
    row: Binding | undefined,
    ...[method, p]: Call<'complete' | 'reference' | 'follow'>
  ) {
    check(row, 'error.selectAcp')
    if (method === 'complete') {
      const prefix = p.prefix || ''
      const files = await complete(
        row.cwd,
        prefix.startsWith('~/') ? homedir() + prefix.slice(1) : prefix,
      )
      return files.map((f) => ({
        ...f,
        ...(!f.directory ? fileRef(f.path) : {}),
      }))
    }
    check(isAbsolute(p.path) && !/[\r\n\0"]/.test(p.path), 'error.invalidPath')
    if (method === 'follow') {
      const [path, root] = await Promise.all([
        realpath(p.path),
        realpath(row.cwd),
      ])
      return path.startsWith(root + sep) && (await stat(path)).isFile()
        ? path
        : null
    }
    const r = fileRef(p.path)
    check((await stat(r.path)).isFile(), 'error.regularFile')
    if (p.kind === 'binary' && r.kind === 'text') delete r.mime
    if (p.kind === 'link' || p.kind === 'binary') r.kind = p.kind
    if (p.start != null) {
      check(
        r.kind === 'text' &&
          Number.isInteger(p.start) &&
          p.start > 0 &&
          Number.isInteger(p.end) &&
          p.end !== undefined &&
          p.end >= p.start,
        'error.lines',
      )
      Object.assign(r, { start: p.start, end: p.end })
    }
    // A literal @path in pasted text must never turn into a filesystem read.
    const token =
      '@"' + r.path + '"' + (r.start ? '#L' + r.start + '-L' + r.end : '')
    const refs = (this.references.get(p.session) || []).filter(
      (x) => x.expires > Date.now(),
    )
    check(refs.length < 128, 'error.attachmentCount')
    refs.push({ ...r, token, chat: row.id, expires: Date.now() + 300000 })
    this.references.set(p.session, refs)
    return token
  }
  consume(
    session: string,
    row: Chat,
    input: { text: string; refs: Reference[] },
  ) {
    const remaining: Registered[] = [],
      refs = this.references.get(session) || []
    for (const r of refs.sort((a, b) => b.token.length - a.token.length)) {
      if (r.expires < Date.now()) continue
      if (r.chat !== row.id || !input.text.includes(r.token)) {
        remaining.push(r)
        continue
      }
      const token = '@[ACP ' + randomUUID() + ']'
      input.text = input.text.replace(r.token, token)
      input.refs.push({ ...r, token })
    }
    this.references.set(session, remaining)
  }
}
