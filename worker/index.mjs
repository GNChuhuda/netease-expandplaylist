import api from './api/index.js'
import { handleApi, pagesOrigin } from './online.mjs'

const routes = /^\/api\/(qr|check|logout|session|playlists|tracks|album|similar|related|popular|exclusions|create|add|inspect|append)$/
const requestHeaders = new Set([
  'content-type',
  'x-studio-tab',
  'x-studio-session',
  'x-studio-user',
])

function empty(status) {
  return new Response(null, {
    status,
    headers: {
      'cache-control': 'private, no-store, max-age=0',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
      vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
    },
  })
}

// A CORS allowlist limits which browser pages can read this API. Playlist
// authorization always requires a separate, verified NetEase QR session.
export async function handleWorker(request, env, upstream) {
  const url = new URL(request.url)
  if (!routes.test(url.pathname) || url.search || url.hash) return empty(404)
  const h = request.headers
  if (
    h.get('origin') !== pagesOrigin ||
    h.has('cookie') ||
    h.has('authorization')
  ) return empty(403)
  if (request.method === 'OPTIONS') {
    const requested = (h.get('access-control-request-headers') || '')
      .toLowerCase()
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
    if (
      h.get('access-control-request-method') !== 'POST' ||
      requested.some((name) => !requestHeaders.has(name))
    ) return empty(403)
    const res = empty(204)
    res.headers.set('Access-Control-Allow-Origin', pagesOrigin)
    res.headers.set('Access-Control-Allow-Methods', 'POST')
    res.headers.set('Access-Control-Allow-Headers', [...requestHeaders].join(', '))
    res.headers.set('Access-Control-Max-Age', '600')
    return res
  }
  if (request.method !== 'POST') return empty(405)
  const res = await handleApi(request, env, upstream)
  res.headers.set('Access-Control-Allow-Origin', pagesOrigin)
  res.headers.set('Access-Control-Expose-Headers', 'X-Studio-Session')
  res.headers.set('Vary', 'Origin')
  return res
}

export default {
  fetch(request, env) {
    return handleWorker(request, env, api)
  },
}
