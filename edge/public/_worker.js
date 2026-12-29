// Cloudflare Pages advanced mode. No public upstream URL, assets fallback,
// session secret, body parsing or storage belongs in this entry point.
const endpoint = 'https://shiyin-connect.pages.dev'
const site = 'https://gnchuhuda.github.io'
const routes = /^\/api\/(qr|check|logout|session|playlists|tracks|album|similar|related|popular|exclusions|create|add|inspect|append)$/
const requestHeaders = new Set(['content-type', 'x-studio-tab', 'x-studio-session', 'x-studio-user'])

function empty(status) {
  return new Response(null, {
    status,
    headers: {
      'cache-control': 'private, no-store, max-age=0',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (request.url !== endpoint + pathname || !routes.test(pathname)) return empty(404)
    const { headers, method } = request
    if (headers.get('origin') !== site || headers.has('cookie') || headers.has('authorization') ||
        headers.has('proxy-authorization') || headers.has('upgrade')) return empty(403)
    if (method === 'OPTIONS') {
      const requested = (headers.get('access-control-request-headers') || '').toLowerCase().split(',')
      if (headers.get('access-control-request-method') !== 'POST' ||
          requested.some(name => name.trim() && !requestHeaders.has(name.trim()))) return empty(403)
    } else if (method === 'POST') {
      if (!/^application\/json(?:;|$)/i.test(headers.get('content-type')) ||
          !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(headers.get('x-studio-tab'))) return empty(403)
    } else return empty(405)

    try {
      // The original request URL keeps this session bound to the Pages origin.
      // Only the service binding can process it. Never replay a failed write.
      const response = await env.STUDIO.fetch(request)
      if (response.headers.has('set-cookie') || (response.status >= 300 && response.status < 400))
        return empty(502)
      return response
    } catch {
      return empty(503)
    }
  },
}
