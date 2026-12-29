import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { handleWorker } from '../worker/index.mjs'

const root = new URL('../edge/', import.meta.url)
const config = JSON.parse(await readFile(new URL('wrangler.jsonc', root), 'utf8'))
const code = await readFile(new URL('public/_worker.js', root), 'utf8')
const { default: edge } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const endpoint = 'https://' + config.name + '.pages.dev'
const origin = 'https://gnchuhuda.github.io'
const methods = [
  'qr', 'check', 'session', 'logout', 'playlists', 'tracks', 'album', 'similar', 'related',
  'popular', 'exclusions', 'create', 'add', 'inspect', 'append',
]

function request(path = '/api/session', { method = 'POST', host = endpoint, headers, body = '{}' } = {}) {
  const values = new Headers({ Origin: origin })
  if (method === 'OPTIONS') {
    values.set('Access-Control-Request-Method', 'POST')
    values.set('Access-Control-Request-Headers', 'Content-Type, X-Studio-Tab, X-Studio-User, X-Studio-Session')
  } else {
    values.set('Content-Type', 'application/json')
    values.set('X-Studio-Tab', randomUUID())
  }
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === null) values.delete(key)
    else values.set(key, value)
  }
  return new Request(host + path, { method, headers: values, body: method === 'POST' ? body : undefined })
}

test('Pages 只打包备用入口，预览不绑定服务，生产绑定现有 Worker', async () => {
  assert.deepEqual(await readdir(new URL('public/', root)), ['_worker.js'])
  assert.equal(config.pages_build_output_dir, './public')
  assert.deepEqual(config.services, [{ binding: 'STUDIO', service: 'shiyin-playlist' }])
  assert.deepEqual(config.env.preview.services, [])
  assert.equal(config.send_metrics, false)
  assert.equal(config.upload_source_maps, false)
  assert.doesNotMatch(JSON.stringify(config) + code, /SESSION_KEY|console\.|workers\.dev|env\.ASSETS/)
})

test('仅允许生产域名及允许的路径、请求类型和来源，其他请求不触及服务', async () => {
  let called = 0
  const env = { STUDIO: { fetch() { called++ } } }
  const invalid = [
    ...['/', '/_worker.js', '/api/', '/api/check/', '/api/other', '/api/append?target=123',
      '/api/qr?', '/api/qr#key', '/api/https://example.org', '/api/inspect%2Fappend'].map(path => request(path)),
    ...[endpoint.replace('https:', 'http:'), endpoint + ':8443', endpoint + '.example.org',
      endpoint.replace('://', '://preview.')].map(host => request(undefined, { host })),
    ...['GET', 'HEAD', 'PUT', 'DELETE'].map(method => request('/api/append', { method })),
    ...[
      { Origin: null }, { Origin: 'null' }, { Origin: origin + '.example' }, { Cookie: 'demo' },
      { Authorization: 'demo' }, { 'Proxy-Authorization': 'demo' }, { Upgrade: 'websocket' },
      { 'Content-Type': 'text/plain' }, { 'X-Studio-Tab': 'invalid' },
    ].map(headers => request(undefined, { headers })),
    ...[
      { 'Access-Control-Request-Method': 'PUT' },
      { 'Access-Control-Request-Headers': 'X-Studio-Tab, Authorization' },
      { Cookie: 'demo' },
    ].map(headers => request('/api/append', { method: 'OPTIONS', headers })),
  ]
  for (const req of invalid) {
    const res = await edge.fetch(req, env)
    assert.ok([403, 404, 405].includes(res.status))
    assert.match(res.headers.get('cache-control'), /no-store/)
    assert.ok(!res.headers.has('access-control-allow-origin'))
    assert.equal(await res.text(), '')
  }
  assert.equal(called, 0)
})

test('所有允许路径的预检均由真实 Worker 校验，POST 原样透传到内部绑定', async t => {
  const outside = t.mock.method(globalThis, 'fetch', assert.fail)
  for (const name of methods) {
    const path = '/api/' + name
    const preflight = await edge.fetch(request(path, { method: 'OPTIONS' }), {
      STUDIO: { fetch: req => handleWorker(req, {}, {}) },
    })
    assert.equal(preflight.status, 204, name)
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
    assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST')
    const input = request(path, {
      body: '{"id":7}', headers: { 'X-Studio-Session': 'example', 'X-Studio-User': '30' },
    })
    let forwarded
    const expected = Response.json({ ok: true }, { headers: { 'X-Studio-Session': 'updated' } })
    const res = await edge.fetch(input, { STUDIO: { fetch(req) { forwarded = req; return expected } } })
    assert.equal(forwarded, input)
    assert.equal(await forwarded.text(), '{"id":7}')
    assert.equal(res, expected)
  }
  assert.equal(outside.mock.callCount(), 0)
})

test('备用入口保留会话头与来源绑定，同一标签页的会话不可直接迁移到另一入口', async t => {
  const outside = t.mock.method(globalThis, 'fetch', assert.fail)
  const secrets = { SESSION_KEY: randomBytes(32).toString('hex') }
  const reply = data => ({ status: 200, body: { code: 200, ...data } })
  const upstream = {
    login_qr_key: () => reply({ data: { unikey: 'fixture' } }),
    login_qr_create: () => reply({ data: { qrimg: 'test-image' } }),
    login_qr_check: () => reply({ code: 801 }),
  }
  const studio = req => handleWorker(req, secrets, upstream)
  const env = { STUDIO: { fetch: studio } }
  const headers = { 'X-Studio-Tab': randomUUID() }
  const qr = await edge.fetch(request('/api/qr', { headers }), env)
  assert.equal(qr.status, 200)
  assert.equal(qr.headers.get('access-control-expose-headers'), 'X-Studio-Session')
  assert.match(qr.headers.get('cache-control'), /no-store/)
  headers['X-Studio-Session'] = qr.headers.get('x-studio-session')
  assert.ok(headers['X-Studio-Session'])
  const same = await edge.fetch(request('/api/check', { headers }), env)
  assert.deepEqual(await same.json(), { code: 801 })
  const other = await studio(request('/api/check', { host: 'https://worker.example', headers }))
  assert.deepEqual(await other.json(), { code: 800 })
  assert.equal(other.headers.get('x-studio-session'), 'clear')
  assert.equal(outside.mock.callCount(), 0)
})

test('内部绑定故障不打日志、不向公网回退、不重试写入，不转发重定向或 Cookie', async t => {
  const outside = t.mock.method(globalThis, 'fetch', assert.fail)
  const failed = t.mock.fn(() => { throw new Error('private-example') })
  for (const env of [
    {}, { STUDIO: { fetch: failed } },
    { STUDIO: { fetch: () => Response.redirect('https://example.org/') } },
    { STUDIO: { fetch: () => Response.json({}, { headers: { 'Set-Cookie': 'private-example' } }) } },
  ]) {
    const res = await edge.fetch(request('/api/append'), env)
    assert.ok([502, 503].includes(res.status))
    assert.equal(await res.text(), '')
    assert.match(res.headers.get('cache-control'), /no-store/)
    assert.ok(!res.headers.has('set-cookie') && !res.headers.has('location'))
  }
  assert.equal(failed.mock.callCount(), 1)
  assert.equal(outside.mock.callCount(), 0)
})
