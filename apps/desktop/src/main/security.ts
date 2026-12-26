import { timelineSend } from '../shared/encrypted-room'
import { socialPath } from '../shared/social'
export function isTrustedSender(
  sender: unknown,
  frame: { url: string } | null,
  owner: { webContents: { mainFrame: unknown } } | null,
  expectedUrl: string
): boolean {
  return Boolean(owner && sender === owner.webContents && frame === owner.webContents.mainFrame && frame?.url === expectedUrl)
}

export function isProtectedStorageBackend(available: boolean, platform: string, backend?: string): boolean {
  if (!available) return false
  return platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].some(name => name === backend)
}

export function rendererAssetPath(requestUrl: string, page: 'index' | 'session'): string | undefined {
  const url = new URL(requestUrl)
  if (url.protocol !== 'messenger:' || url.host !== page || url.username || url.password || url.search || url.hash) return
  if (url.pathname === `/${page}.html` || /^\/assets\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(url.pathname)) {
    return url.pathname.slice(1)
  }
}

export function isSessionRequest(requestUrl: string, homeserver: string | null, method = 'GET'): boolean {
  const url = new URL(requestUrl)
  if (url.origin !== homeserver || url.username || url.password) return false
  if (url.pathname === socialPath) return !url.search && !url.hash && (method === 'POST' || method === 'OPTIONS')
  if (url.pathname === '/_matrix/media/v3/upload') return !url.search && !url.hash && (method === 'POST' || method === 'OPTIONS')
  if (url.pathname.startsWith('/_matrix/client/v1/media/')) {
    return /^\/_matrix\/client\/v1\/media\/download\/[^/]+\/[a-z\d_-]+$/iu.test(url.pathname) &&
      url.search === '?allow_remote=false&allow_redirect=false' && !url.hash && (method === 'GET' || method === 'OPTIONS')
  }
  if (!url.pathname.startsWith('/_matrix/client/')) return false
  try {
    const send = timelineSend(url.pathname)
    return !send || send.type === 'm.room.encrypted'
  } catch {
    return false
  }
}
