import Fuse from 'fuse.js'
import type { Preset } from './events.js'
// An argv editor, not a shell. No expansion of $variables, substitutions or pipes.
export function parseCommand(line: string) {
  let word = '',
    quote = '',
    started = false
  const words: string[] = []
  const flush = () => {
    if (started) words.push(word)
    word = ''
    started = false
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (!quote && /\s/.test(c)) {
      flush()
      continue
    }
    started = true
    if (c === quote) {
      quote = ''
      continue
    }
    if (!quote && (c === "'" || c === '"')) {
      quote = c
      continue
    }
    if (
      c === '\\' &&
      quote !== "'" &&
      i + 1 < line.length &&
      (/["\\]/.test(line[i + 1]) || (!quote && /[\s']/.test(line[i + 1])))
    ) {
      word += line[++i]
      continue
    }
    if (!quote && /[|;&><\x60]/.test(c))
      throw Error('只需填写启动命令和参数，不支持管道或重定向')
    word += c
  }
  if (quote) throw Error('启动命令里的引号没有闭合')
  flush()
  const [command, ...args] = words
  if (!command) throw Error('请填写启动命令')
  return { command, args }
}
export function formatCommand({
  command,
  args = [],
}: {
  command?: string
  args?: string[]
}) {
  return [command, ...args]
    .map((s) =>
      s && /^[\w@./:=+-]+$/.test(s)
        ? s
        : '"' + (s || '').replace(/["\\]/g, '\\$&') + '"',
    )
    .join(' ')
}

export function search(items: Preset[], query: string, fuzzy = false) {
  const norm = (v: string) => v.toLowerCase().replace(/[\s_.-]/g, '')
  const q = norm(query)
  const exact = items.filter((a) =>
    [a.name, a.id, ...a.bin, a.pkg || ''].some((v) => norm(v).includes(q)),
  )
  if (exact.length || !fuzzy || q.length < 3) return exact
  return new Fuse(items, {
    keys: ['name', 'id', 'bin', 'pkg'],
    threshold: 0.3,
    ignoreLocation: true,
  })
    .search(query)
    .map((r) => r.item)
}
