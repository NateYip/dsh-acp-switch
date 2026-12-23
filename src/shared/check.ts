import { zh, en } from './errors.js'

export type MessageKey = keyof typeof zh
type Params = { name?: string }

export function formatMessage(
  key: MessageKey,
  params: Params = {},
  locale = 'zh',
) {
  return (locale === 'zh' ? zh : en)[key].replace(
    '{name}',
    () => params.name ?? '',
  )
}

// Only tagged, plugin-owned errors are translated. Agent text is never parsed.
export class AcpError extends Error {
  constructor(
    readonly key: MessageKey,
    readonly params: Params = {},
    locale?: string,
  ) {
    super(formatMessage(key, params, locale))
  }
  get code() {
    return 'acp/' + this.key.slice('error.'.length)
  }
}
export function problem(key: MessageKey, params?: Params) {
  return new AcpError(key, params)
}
export function check(
  ok: unknown,
  key: MessageKey,
  params?: Params,
  locale?: string,
): asserts ok {
  if (!ok) throw new AcpError(key, params, locale)
}
export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : zh['error.unknown']
}
export function codeOf(error: unknown) {
  return error && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}
