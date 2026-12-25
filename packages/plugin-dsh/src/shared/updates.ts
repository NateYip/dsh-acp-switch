export interface UpdateState {
  current: string
  source: 'local' | 'git' | 'registry' | 'unknown'
  auto: boolean
  latest?: string
  checked?: number
  error?: boolean
  token?: string
  busy?: boolean
  pendingBuilds?: string[]
  outcome?: 'applied' | 'restart' | 'failed' | 'pending' | 'busy'
}

export const stable = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
export function newer(latest: string, current: string) {
  if (!stable.test(latest) || !stable.test(current)) return false
  const a = latest.split('.').map(Number)
  const b = current.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}
