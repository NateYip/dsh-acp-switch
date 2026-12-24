import type { UiContext } from '../types.js'
import { uiService } from './services.js'
export function openFile(
  ctx: UiContext,
  session: string,
  path: string,
  line?: number,
) {
  if (!path || /[\0\r\n]/.test(path)) return
  const sidebar = uiService(ctx, 'sidebarRight')
  if (typeof sidebar?.openResource !== 'function') return
  const enc = (v: string) => encodeURIComponent(v).replace(/%3A/gi, ':')
  const address =
    'dsh-resource://file/session/' +
    enc(session) +
    '/' +
    path.replace(/\\/g, '/').split('/').map(enc).join('/')
  if (line && Number.isInteger(line) && line > 0)
    sidebar.openResource(address, { params: { line } })
  else sidebar.openResource(address)
}
