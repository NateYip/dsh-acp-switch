import { open, readdir } from 'node:fs/promises'
import { resolve, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { check } from '../shared/check.js'

import type { ContentBlock, PromptCapabilities } from '@agentclientprotocol/sdk'
import type { Input, Part } from '../shared/events.js'
import { fileTypeFromBuffer } from 'file-type'
export const limits = {
  text: 256 * 1024,
  image: 10 * 1024 ** 2,
  audio: 25 * 1024 ** 2,
  binary: 10 * 1024 ** 2,
}
export async function complete(cwd: string, prefix: string) {
  const path = resolve(cwd, prefix),
    dir = prefix === '' || prefix.endsWith('/') ? path : dirname(path)
  const start = dir === path ? '' : basename(path)
  return (await readdir(dir, { withFileTypes: true }))
    .filter(
      (e) =>
        e.name.toLowerCase().startsWith(start.toLowerCase()) &&
        (e.isFile() || e.isDirectory()),
    )
    .slice(0, 50)
    .map((e) => ({
      name: e.name,
      path: resolve(dir, e.name) + (e.isDirectory() ? '/' : ''),
      directory: e.isDirectory(),
    }))
}
async function read(path: string, max: number) {
  const f = await open(path, 'r')
  try {
    const stat = await f.stat()
    check(stat.isFile() && stat.size <= max, 'error.fileSize')
    const buf = Buffer.alloc(stat.size)
    let n = 0
    while (n < buf.length) {
      const r = await f.read(buf, n, buf.length - n)
      if (!r.bytesRead) break
      n += r.bytesRead
    }
    return buf.subarray(0, n)
  } finally {
    await f.close()
  }
}
export async function prepare(
  cwd: string,
  { text, refs = [] }: Input,
  caps: PromptCapabilities | null = {},
) {
  check(typeof text === 'string' && Array.isArray(refs), 'error.input')
  const parts: Part[] = [],
    prompt: ContentBlock[] = []
  let offset = 0,
    total = 0
  function plain(v: string) {
    if (v) {
      const block: ContentBlock = { type: 'text', text: v }
      parts.push(block)
      prompt.push(block)
    }
  }
  const ordered = refs
    .map((r) => ({ ...r, index: text.indexOf(r.token) }))
    .filter((r) => r.index >= 0)
    .sort((a, b) => a.index - b.index)
  for (const r of ordered) {
    check(r.token && r.index >= offset, 'error.duplicate')
    plain(text.slice(offset, r.index))
    offset = r.index + r.token.length
    const { kind, name, start, end } = r
    const path = r.path ? resolve(cwd, r.path) : null
    const uri = path
      ? pathToFileURL(path).href
      : 'attachment:///' + encodeURIComponent(name)
    if (kind === 'link') {
      check(path, 'error.path')
      const link: ContentBlock = { type: 'resource_link', uri, name }
      parts.push(link)
      prompt.push(link)
      continue
    }
    check(Object.hasOwn(limits, kind), 'error.attachment')
    const media = kind === 'image' || kind === 'audio'
    if (media) check(caps?.[kind], 'error.media', { name: String(kind) })
    check(path || typeof r.data === 'string', 'error.reselectAttachment', {
      name: String(name),
    })
    const bytes = path
      ? await read(path, limits[kind])
      : Buffer.from(r.data!, 'base64')
    total += bytes.length
    check(
      bytes.length <= limits[kind] && total <= 40 * 1024 ** 2,
      'error.attachmentSize',
    )
    // Only inspect bytes after the user submits. The picker never reads the file.
    const detected =
      kind === 'binary'
        ? await fileTypeFromBuffer(bytes.subarray(0, 8192)).catch(
            () => undefined,
          )
        : undefined
    const mimeType =
      detected?.mime ||
      r.mime ||
      (kind === 'text' ? 'text/plain' : 'application/octet-stream')
    if (media) check(mimeType.startsWith(kind + '/'), 'error.mediaType')
    let block: ContentBlock
    if (kind === 'text') {
      let value = new TextDecoder('utf8', { fatal: true }).decode(bytes)
      if (start) {
        check(
          Number.isInteger(start) &&
            start >= 1 &&
            (!end || (Number.isInteger(end) && end >= start)),
          'error.lines',
        )
        value = value
          .split(/\r?\n/)
          .slice(start - 1, end)
          .join('\n')
      }
      block = { type: 'resource', resource: { uri, mimeType, text: value } }
    } else if (media)
      block = { type: kind, mimeType, data: bytes.toString('base64') }
    else
      block = {
        type: 'resource',
        resource: { uri, mimeType, blob: bytes.toString('base64') },
      }
    parts.push({ ...block, name, start, end, uri })
    if (!media && !caps?.embeddedContext) {
      check(path, 'error.linksOnly')
      prompt.push({
        type: 'resource_link',
        uri: start ? uri + '#L' + start + (end ? '-L' + end : '') : uri,
        name,
      })
    } else prompt.push(block)
  }
  plain(text.slice(offset))
  check(prompt.length && text.trim(), 'error.empty')
  return {
    prompt,
    event: { sessionUpdate: 'user' as const, text, prompt_parts: parts },
  }
}
