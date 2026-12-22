export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : '未知错误'
}
export function codeOf(error: unknown) {
  return error && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}
