import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import worker, { handleWorker } from './index.mjs'

const origin = 'https://gnchuhuda.github.io'
const server = 'https://worker.example'
const user = { id: 42, name: '测试用户', avatar: '' }
const image = 'data:image/png;base64,AA=='
const ok = (body, cookie = []) => ({
  status: 200,
  body: { code: 200, ...body },
  cookie,
})

// Each tab has one in-memory envelope. Each uses a distinct simulated
// NetEase profile and secret so a wrong-account request cannot silently pass.
function browser(
  env = { SESSION_KEY: randomBytes(32).toString('hex') },
  profile = user,
  endpoint = server,
) {
  const tab = randomUUID()
  const pendingKey = 'pending-secret-' + profile.id
  const credential = 'login-secret-' + profile.id
  let envelope = ''
  let account = ''
  const writes = []
  const api = {
    login_qr_key: () => ok({ data: { unikey: pendingKey } }),
    login_qr_create: ({ key }) => {
      assert.equal(key, pendingKey)
      return ok({ data: { qrimg: image } })
    },
    login_qr_check: ({ key }) => {
      assert.equal(key, pendingKey)
      return ok({ code: 803 }, [
        'MUSIC_U=' + credential + '; Path=/; HttpOnly',
        '__csrf=csrf-secret; Path=/',
      ])
    },
    login_status: ({ cookie }) => {
      assert.equal(cookie.MUSIC_U, credential)
      return ok({
        data: {
          code: 200,
          profile: { userId: profile.id, nickname: profile.name, avatarUrl: '' },
        },
      })
    },
    user_playlist: ({ uid, cookie }) => {
      assert.equal(Number(uid), profile.id)
      assert.equal(cookie.MUSIC_U, credential)
      return ok({ playlist: [{ id: 7, userId: profile.id, name: '原歌单' }] })
    },
    playlist_create: ({ name, privacy, cookie }) => {
      assert.equal(cookie.MUSIC_U, credential)
      writes.push({ name, privacy })
      return ok({ id: 89 })
    },
    playlist_tracks: ({ op, pid, tracks, cookie }) => {
      assert.equal(cookie.MUSIC_U, credential)
      writes.push({ op, pid, tracks })
      return ok({})
    },
  }

  // Only successful calls advance this simulated browser. A rejected request
  // from another client must not erase this browser's copy of the envelope.
  async function invoke(method, data, overrides = {}) {
    const headers = new Headers({
      Origin: origin,
      'Sec-Fetch-Site': 'cross-site',
      'Content-Type': 'application/json',
      'X-Studio-Tab': tab,
    })
    if (envelope) headers.set('X-Studio-Session', envelope)
    if (account) headers.set('X-Studio-User', account)
    for (const [name, value] of Object.entries(overrides)) {
      if (value == null) headers.delete(name)
      else headers.set(name, value)
    }
    const request = new Request(endpoint + '/api/' + method, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    })
    const response = await handleWorker(request, env, api)
    const text = await response.text()
    assert.match(response.headers.get('cache-control'), /\bno-store\b/)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    const session = response.headers.get('x-studio-session') || ''
    assert.equal(response.headers.has('set-cookie'), false)
    assert.equal(response.headers.has('access-control-allow-credentials'), false)
    if (response.status === 200 || response.headers.has('content-type')) {
      assert.equal(response.headers.get('access-control-allow-origin'), origin)
      assert.equal(response.headers.get('access-control-expose-headers'), 'X-Studio-Session')
    }
    assert.doesNotMatch(
      text + JSON.stringify([...response.headers]),
      /login-secret|csrf-secret|pending-secret|MUSIC_U=|__csrf=/i,
    )
    if (session && session !== 'clear') assert.match(session, /^[\w-]{36,3900}$/)
    return { status: response.status, session, text }
  }

  async function post(method, data = {}, headers = {}) {
    const { status, session, text } = await invoke(method, data, headers)
    assert.equal(status, 200, method)
    const result = JSON.parse(text)
    if (
      method === 'qr' ||
      (method === 'check' && result.code === 803) ||
      (account && method !== 'logout')
    ) {
      assert.match(session, /^[\w-]{36,3900}$/)
    }
    if (method === 'logout') assert.equal(session, 'clear')
    if (session === 'clear') {
      envelope = ''
      account = ''
    } else if (session) envelope = session
    if (method === 'check' && result.code === 803) {
      account = String(result.user.id)
    }
    return result
  }

  async function deny(method, data = {}, headers = {}, expected) {
    const { status, session } = await invoke(method, data, headers)
    if (status === 401 || status === 409) assert.equal(session, 'clear')
    if (expected) assert.equal(status, expected, method)
    else assert.ok(status >= 400 && status < 500, method + ': ' + status)
  }

  async function login() {
    assert.deepEqual(await post('qr'), { image })
    const pending = envelope
    assert.deepEqual(await post('check'), { code: 803, user: profile })
    assert.notEqual(envelope, pending)
  }
  return { api, env, tab, post, deny, login, writes, token: () => envelope }
}

test('预检仅允许指定 Pages 来源、POST 和四个请求头，不发送浏览器凭证', async () => {
  const expected = ['content-type', 'x-studio-session', 'x-studio-tab', 'x-studio-user']
  function preflight(override = {}, path = '/api/qr') {
    const headers = {
      Origin: origin,
      'Sec-Fetch-Site': 'cross-site',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers':
        'X-Studio-Tab, x-studio-session, Content-Type, X-Studio-User',
      ...override,
    }
    return worker.fetch(new Request(server + path, { method: 'OPTIONS', headers }), {})
  }
  for (const name of [
    'qr', 'check', 'playlists', 'tracks', 'album', 'create', 'add', 'logout', 'session',
    'similar', 'popular', 'related', 'exclusions', 'inspect', 'append',
  ]) {
    const res = await preflight({}, '/api/' + name)
    assert.equal(res.status, 204)
    const h = res.headers
    assert.equal(h.get('access-control-allow-origin'), origin)
    assert.equal(h.get('access-control-allow-methods'), 'POST')
    assert.deepEqual(h.get('access-control-allow-headers').split(', ').sort(), expected)
    assert.equal(h.has('access-control-allow-credentials'), false)
    assert.equal(h.has('set-cookie'), false)
    assert.match(h.get('vary'), /Origin/)
    assert.equal(await res.text(), '')
  }
  for (const override of [
    { Origin: 'null' }, { Origin: 'https://gnchuhuda.github.io.example' },
    { Origin: 'http://gnchuhuda.github.io' }, { Origin: 'https://other.github.io' },
    { 'Access-Control-Request-Method': 'PUT' },
    { 'Access-Control-Request-Headers': 'Content-Type, Authorization' },
  ]) {
    const res = await preflight(override)
    assert.equal(res.status, 403)
    assert.equal(res.headers.has('access-control-allow-origin'), false)
  }
  assert.equal((await preflight({}, '/api/qr?key=1')).status, 404)
  assert.equal((await preflight({}, '/api/unknown')).status, 404)
  assert.equal((await worker.fetch(new Request(server + '/api/qr', {
    headers: { Origin: origin },
  }), {})).status, 405)
})

test('同一密钥下另一 Worker 地址也不能使用此站点的会话', async () => {
  const a = browser()
  await a.login()
  const b = browser(a.env, user, 'https://other.example')
  await b.deny('playlists', {}, {
    'X-Studio-Tab': a.tab,
    'X-Studio-User': String(user.id),
    'X-Studio-Session': a.token(),
  }, 401)
  assert.deepEqual(await a.post('session'), { user })
})

test('二维码超过 3 分钟无法换取登录状态', async (t) => {
  const a = browser()
  await a.post('qr')
  const later = Date.now() + 180000
  t.mock.method(Date, 'now', () => later)
  assert.deepEqual(await a.post('check'), { code: 800 })
  assert.equal(a.token(), '')
  await a.deny('playlists', {}, {}, 401)
})

test('跨站请求只允许指定 Pages 来源和有效的标签页标识，未扫码无法读写', async () => {
  const b = browser()
  await b.deny('qr', {}, { Origin: 'https://other.example' })
  await b.deny('qr', {}, { Origin: 'null' })
  await b.deny('qr', {}, { Origin: null })
  await b.deny('qr', {}, { Cookie: 'a=1' })
  await b.deny('qr', {}, { Authorization: 'test' })
  await b.deny('qr', {}, { 'X-Studio-Tab': null })
  await b.deny('qr', {}, { 'X-Studio-Tab': '-'.repeat(36) })
  await b.deny('qr', {}, { 'Content-Type': 'text/plain' })
  assert.deepEqual(await b.post('session'), { user: null })
  assert.deepEqual(await b.post('check'), { code: 800 })
  await b.deny('playlists')
  await b.deny('tracks', { id: 7 })
  await b.deny('album', { id: 8 })
  await b.deny('create', { name: '新歌单', privacy: 10 })
  await b.deny('add', { id: 89, ids: [1] })
  await b.deny('inspect', { id: 7 }, {}, 401)
  await b.deny('append', { id: 7, ids: [1], confirm: true }, {}, 401)
  assert.deepEqual(b.writes, [])
})

test('超出请求体字节限制或服务密钥未配置时不会向网易云取码', async () => {
  const b = browser()
  let requests = 0
  b.api.login_qr_key = () => {
    requests++
    return ok({ data: { unikey: 'pending-secret' } })
  }
  await b.deny('qr', { text: '字'.repeat(6000) }, {}, 413)
  await b.deny('qr', {}, { 'Content-Length': '16384' }, 413)
  delete b.env.SESSION_KEY
  await b.deny('qr', {}, {}, 503)
  assert.equal(requests, 0)
})

test('登录和访问只依赖网易云会话，不依赖 ChatGPT 身份', async () => {
  const b = browser()
  const first = { 'oai-authenticated-user-id': 'first' }
  const second = { 'oai-authenticated-user-id': 'second' }
  await b.deny('playlists', {}, first, 401)
  assert.deepEqual(await b.post('qr', {}, first), { image })
  assert.deepEqual(await b.post('check', {}, second), { code: 803, user })
  for (const headers of [first, {}, second]) {
    assert.deepEqual(await b.post('session', {}, headers), { user })
    assert.equal((await b.post('playlists', {}, headers)).playlists[0].id, 7)
  }
})

test('扫码前只允许轮询，授权后返回精简资料，退出时清理浏览器凭证', async () => {
  const b = browser()
  const approve = b.api.login_qr_check
  assert.deepEqual(await b.post('qr'), { image })
  for (const code of [801, 802]) {
    b.api.login_qr_check = () => ok({ code })
    assert.deepEqual(await b.post('check'), { code })
    await b.deny('playlists')
    await b.deny('create', { name: '新歌单', privacy: 10 })
    await b.deny('add', { id: 89, ids: [1] })
  }
  assert.deepEqual(b.writes, [])
  b.api.login_qr_check = approve
  assert.deepEqual(await b.post('check'), { code: 803, user })
  assert.deepEqual(await b.post('session'), { user })
  assert.equal((await b.post('playlists')).playlists[0].id, 7)
  await b.post('logout')
  assert.deepEqual(await b.post('session'), { user: null })
  await b.deny('playlists')
})

test('过期二维码及缺少上游登录凭证的扫码结果都不能建立会话', async () => {
  const b = browser()
  await b.post('qr')
  b.api.login_qr_check = () => ok({ code: 800 })
  assert.deepEqual(await b.post('check'), { code: 800 })
  await b.deny('playlists')
  await b.post('qr')
  b.api.login_qr_check = () => ok({ code: 803 })
  await b.deny('check', {}, {}, 502)
  await b.deny('playlists')
})

test('本机草稿密钥仅随已认证的扫码与会话响应下发，未扫码、跨标签页、过期或退出均不返回', async t => {
  const b = browser()
  b.env.DRAFT_KEY = randomBytes(32).toString('hex')
  const impersonate = { 'X-Studio-User': '43' }
  assert.deepEqual(await b.post('session', { id: 43 }, impersonate), { user: null })
  assert.deepEqual(await b.post('qr'), { image })
  const approve = b.api.login_qr_check
  for (const code of [801, 802]) {
    b.api.login_qr_check = () => ok({ code })
    assert.deepEqual(await b.post('check'), { code })
    assert.deepEqual(await b.post('session'), { user: null })
  }
  b.api.login_qr_check = approve
  const login = await b.post('check', { id: 43 }, impersonate)
  assert.match(login.draftKey, /^[0-9a-f]{64}$/)
  assert.notEqual(login.draftKey, b.env.DRAFT_KEY)
  assert.notEqual(login.draftKey, b.env.SESSION_KEY)
  assert.deepEqual(login, { code: 803, user, draftKey: login.draftKey })
  assert.deepEqual(await b.post('session'), { user, draftKey: login.draftKey })
  assert.equal('draftKey' in await b.post('playlists'), false)
  const other = browser(b.env)
  const replay = { 'X-Studio-Session': b.token() }
  assert.deepEqual(await other.post('session', {}, replay), { user: null })
  assert.deepEqual(await b.post('logout'), {})
  assert.deepEqual(await b.post('session'), { user: null })
  const later = Date.now() + 901000
  t.mock.method(Date, 'now', () => later)
  assert.deepEqual(await b.post('session', {}, replay), { user: null })
})

test('草稿密钥按网易云账号隔离，同账号跨线路、换标签、换会话密钥均可恢复', async () => {
  const env = { SESSION_KEY: randomBytes(32).toString('hex'), DRAFT_KEY: randomBytes(32).toString('hex') }
  async function key(profile = user, settings = env, endpoint = server) {
    const b = browser(settings, profile, endpoint)
    await b.post('qr')
    const result = await b.post('check')
    assert.equal(result.code, 803)
    assert.match(result.draftKey, /^[0-9a-f]{64}$/)
    assert.equal((await b.post('session')).draftKey, result.draftKey)
    return result.draftKey
  }
  const first = await key()
  assert.equal(first, await key({ id: '42', name: '改名' }, env, 'https://backup.example'))
  assert.equal(first, await key(user, { ...env, SESSION_KEY: randomBytes(32).toString('hex') }))
  assert.notEqual(first, await key({ ...user, id: 43 }))
  assert.notEqual(first, await key(user, { ...env, DRAFT_KEY: randomBytes(32).toString('hex') }))
})

test('未配置独立草稿密钥或配置错误时仍可登录，不用会话密钥代替', async () => {
  const SESSION_KEY = randomBytes(32).toString('hex')
  for (const DRAFT_KEY of [undefined, 12, 'x'.repeat(64), 'ab', SESSION_KEY.toUpperCase()]) {
    const b = browser({ SESSION_KEY, DRAFT_KEY })
    await b.login()
    assert.deepEqual(await b.post('session'), { user })
  }
})

test('密文被改动、旧私测凭证、跨标签页、账号不匹配均不得写入', async () => {
  const b = browser()
  await b.login()
  const original = b.token()
  const mid = Math.floor(original.length / 2)
  const changed =
    original.slice(0, mid) +
    (original[mid] === 'a' ? 'b' : 'a') +
    original.slice(mid + 1)
  const create = { name: '新歌单', privacy: 10 }
  for (const headers of [
    { 'X-Studio-Session': changed },
    { 'X-Studio-Tab': randomUUID() },
    { 'X-Studio-Session': null, Cookie: '__Host-shiyin=' + original },
    { 'X-Studio-User': null },
    { 'X-Studio-User': '43' },
    { Origin: 'https://other.example' },
  ]) {
    await b.deny('create', create, headers)
  }
  assert.deepEqual(b.writes, [])
  assert.deepEqual(await b.post('session'), { user })
})

test('同一浏览器两个用户并行扫码，读取、写入与退出互不影响', async () => {
  const other = { id: 43, name: '另一个用户', avatar: '' }
  const a = browser()
  const b = browser(a.env, other)
  await Promise.all([a.login(), b.login()])
  assert.notEqual(a.token(), b.token())
  assert.deepEqual(await a.post('session'), { user })
  assert.deepEqual(await b.post('session'), { user: other })
  await Promise.all([a.post('playlists'), b.post('playlists')])
  const plan = { name: '我的扩展歌单', privacy: 10 }
  await a.deny('create', plan, { 'X-Studio-Session': b.token() }, 401)
  await a.deny('create', plan, { 'X-Studio-User': '43' }, 409)
  await b.deny('create', plan, { 'X-Studio-User': '42' }, 409)
  await a.post('create', plan)
  const batch = { id: 89, ids: [1, 2] }
  await b.deny('add', batch, {}, 403)
  await a.post('add', batch)
  assert.deepEqual(a.writes, [plan, { op: 'add', pid: 89, tracks: '1,2' }])
  assert.deepEqual(b.writes, [])
  await a.post('logout')
  assert.equal(a.token(), '')
  assert.notEqual(b.token(), '')
  await a.deny('playlists', {}, {}, 401)
  assert.deepEqual(await b.post('session'), { user: other })
  await b.post('create', plan)
  assert.deepEqual(b.writes, [plan])
  await b.post('logout')
  assert.equal(b.token(), '')
})

test('只允许向本次会话创建的新歌单追加，每次最多 100 首', async () => {
  const b = browser()
  await b.login()
  const create = { name: '扩展歌单', privacy: 10 }
  const batch = { id: 89, ids: [5, 7] }
  await b.deny('create', { ...create, privacy: 20 })
  await b.deny('add', batch)
  assert.equal((await b.post('create', create)).id, 89)
  await b.deny('add', { id: 7, ids: [5] })
  await b.deny('add', {
    id: 89,
    ids: Array.from({ length: 101 }, (_, i) => i + 1),
  })
  await b.deny('delete', batch)
  await b.deny('del', batch)
  await b.post('add', batch)
  assert.deepEqual(b.writes, [create, { op: 'add', pid: 89, tracks: '5,7' }])
  const other = browser(b.env)
  await other.login()
  await other.deny('add', batch)
  assert.deepEqual(other.writes, [])
})

// Separate simulated upstream state for each browser. A detail response can
// change between inspection, confirmation and the next batch.
function existingList(b, ids = [1, 2]) {
  const playlist = {
    id: 7, name: '晚风', userId: 42, creator: { userId: '42', nickname: '不返回' },
    specialType: 0, subscribed: false, privacy: 10, description: '不返回',
    trackIds: ids.map(id => ({ id, extra: '不返回' })),
  }
  b.api.playlist_detail = ({ cookie }) => {
    assert.equal(cookie.MUSIC_U, 'login-secret-42')
    return ok({ playlist: { trackCount: playlist.trackIds.length, ...playlist } })
  }
  const record = b.api.playlist_tracks
  b.api.playlist_tracks = input => {
    const result = record(input)
    playlist.trackIds.push(...input.tracks.split(',').map(id => ({ id })))
    return result
  }
  return playlist
}

test('仅本人创建的普通歌单可追加，核对只返回编号、名称、可见范围和全部曲目编号', async () => {
  const b = browser()
  await b.login()
  const ids = Array.from({ length: 5001 }, (_, i) => i + 1)
  const playlist = existingList(b, ids.map(String))
  b.api.user_playlist = () => ok({ playlist: [
    playlist, { id: 8, specialType: '0', creator: { userId: 42 } },
    { id: 9, specialType: 5, userId: 42 }, { id: 10, specialType: 0, userId: 43 },
    { id: 11, specialType: 0, userId: 42, subscribed: true },
    { id: 12, userId: 42 }, { id: 13, specialType: null, userId: 42 },
  ] })
  const { playlists } = await b.post('playlists')
  assert.deepEqual(playlists.filter(row => row.appendable).map(row => row.id), [7, 8])
  assert.deepEqual(await b.post('inspect', { id: 7 }), { id: 7, name: '晚风', private: true, ids })
  playlist.privacy = '0'
  assert.equal((await b.post('inspect', { id: '7' })).private, false)
  delete playlist.privacy
  assert.equal((await b.post('inspect', { id: 7 })).private, null)
  assert.deepEqual(b.writes, [])
})

test('追加要求核对同一目标并明确确认，不能借用新建歌单的写入权限', async () => {
  const b = browser()
  await b.login()
  const playlist = existingList(b, [])
  const batch = { id: 7, ids: [1], confirm: true }
  await b.deny('append', batch, {}, 403)
  await b.deny('inspect', { id: 7, userId: 42 }, {}, 400)
  await b.post('inspect', { id: 7 })
  await b.deny('add', { id: 7, ids: [1] }, {}, 403)
  await b.deny('append', { ...batch, id: 8 }, {}, 403)
  for (const change of [
    { id: 0 }, { ids: [] }, { ids: ['5', false] }, { ids: [Number.MAX_SAFE_INTEGER + 1] },
    { ids: Array(101).fill(5) }, { confirm: undefined }, { confirm: 'true' }, { confirm: 1 },
    { confirm: false }, { op: 'del' }, { pid: 8 }, { owner: 42 },
  ]) await b.deny('append', { ...batch, ...change }, {}, 400)
  playlist.id = 8
  await b.post('inspect', { id: 8 })
  await b.deny('append', batch, {}, 403)
  assert.deepEqual(b.writes, [])
  await b.post('create', { name: '新歌单', privacy: 10 })
  await b.deny('append', { ...batch, id: 8 }, {}, 403)
  await b.deny('append', { ...batch, id: 89 }, {}, 403)
  await b.post('inspect', { id: 8 })
  await b.post('add', { id: 89, ids: [42] })
  assert.deepEqual(b.writes.at(-1), { op: 'add', pid: 89, tracks: '42' })
})

test('每批复核目标，拒绝红心、其他账号、归属冲突、可见范围变化和不完整曲目列表', async () => {
  const b = browser()
  await b.login()
  const playlist = existingList(b)
  await b.post('inspect', { id: 7 })
  const batch = { id: 7, ids: [5], confirm: true }
  const initial = b.api.playlist_detail
  for (const override of [
    { id: 99 }, { userId: 43 }, { creator: { userId: 43 } }, { userId: null, creator: null },
    { subscribed: true }, { specialType: 5 }, { specialType: '10' }, { specialType: undefined },
    { specialType: null }, { specialType: false },
  ]) {
    b.api.playlist_detail = args => ok({ playlist: { ...initial(args).body.playlist, ...override } })
    await b.deny('inspect', { id: 7 }, {}, 403)
    await b.deny('append', batch, {}, 403)
  }
  for (const override of [
    { trackIds: null }, { trackCount: 3 }, { trackCount: undefined },
    { trackIds: [{ id: 1 }, { id: 0 }] }, { name: '' },
  ]) {
    b.api.playlist_detail = args => ok({ playlist: { ...initial(args).body.playlist, ...override } })
    await b.deny('inspect', { id: 7 }, {}, 502)
    await b.deny('append', batch, {}, 502)
  }
  b.api.playlist_detail = initial
  playlist.privacy = 0
  await b.deny('append', batch, {}, 403)
  assert.deepEqual(b.writes, [])
})

test('跨账号、跨标签页与上游身份变化不能追加，核对与写入使用同一身份', async () => {
  const a = browser()
  const b = browser(a.env, { id: 43, name: '另一账号', avatar: '' })
  await Promise.all([a.login(), b.login()])
  existingList(a)
  const owner = a.api.playlist_detail
  a.api.playlist_detail = args => ({ ...owner(args), cookie: ['MUSIC_U=unexpected-change; Path=/'] })
  await a.post('inspect', { id: 7 })
  const batch = { id: 7, ids: [5], confirm: true }
  await b.deny('append', batch, { 'X-Studio-Session': a.token() }, 401)
  await a.deny('append', batch, { 'X-Studio-User': '43' }, 409)
  await a.deny('append', batch, { 'X-Studio-Tab': randomUUID() }, 401)
  const login = a.api.login_status
  a.api.login_status = () => ok({ data: { profile: { userId: 43 } } })
  await a.deny('inspect', { id: 7 }, {}, 401)
  await a.deny('append', batch, {}, 401)
  assert.deepEqual(a.writes, [])
  assert.deepEqual(b.writes, [])
  a.api.login_status = login
  await a.post('append', batch)
  assert.deepEqual(a.writes, [{ op: 'add', pid: 7, tracks: '5' }])
})

test('按最新曲目去重，重复请求不写入，可在同一目标连续追加百首批次', async () => {
  const b = browser()
  await b.login()
  const playlist = existingList(b)
  await b.post('inspect', { id: 7 })
  playlist.trackIds.push({ id: 3 })
  const batch = { id: '7', ids: [1, 3, '8', 8, 9], confirm: true }
  assert.deepEqual(await b.post('append', batch), { id: 7, added: 2, skipped: 2 })
  assert.deepEqual(await b.post('append', batch), { id: 7, added: 0, skipped: 4 })
  assert.deepEqual(b.writes, [{ op: 'add', pid: 7, tracks: '8,9' }])
  const ids = Array.from({ length: 100 }, (_, i) => i + 10)
  assert.deepEqual(await b.post('append', { ...batch, ids }), { id: 7, added: 100, skipped: 0 })
  assert.equal(b.writes.length, 2)
  assert.deepEqual((await b.post('inspect', { id: 7 })).ids, [1, 2, 3, 8, 9, ...ids])
})

test('写入中断、部分写入与成功响应丢失均不自动重试，重新扫码后可先核对再只补缺失', async () => {
  for (const failure of ['partial', 'lost', 'timeout']) {
    const b = browser()
    await b.login()
    const playlist = existingList(b)
    const batch = { id: 7, ids: [3, 4], confirm: true }
    await b.post('inspect', { id: 7 })
    const write = b.api.playlist_tracks
    let attempts = 0
    b.api.playlist_tracks = input => {
      attempts++
      if (failure !== 'timeout') write({ ...input, tracks: failure === 'partial' ? '3' : '3,4' })
      if (failure === 'partial') return ok({})
      throw new Error('login-secret-42')
    }
    await b.deny('append', batch, {}, 502)
    assert.equal(attempts, 1)
    b.api.playlist_tracks = write
    await b.post('logout')
    await b.login()
    await b.deny('append', batch, {}, 403)
    const current = await b.post('inspect', { id: 7 })
    const missing = batch.ids.filter(id => !current.ids.includes(id))
    assert.equal(missing.length, failure === 'partial' ? 1 : failure === 'lost' ? 0 : 2)
    const writes = b.writes.length
    await b.post('append', batch)
    assert.equal(b.writes.length, writes + Number(!!missing.length))
    if (missing.length) assert.equal(b.writes.at(-1).tracks, missing.join(','))
    assert.deepEqual(playlist.trackIds.map(track => Number(track.id)), [1, 2, 3, 4])
  }
})

test('密钥轮换后，旧会话不再能调用账号接口', async () => {
  const b = browser()
  await b.login()
  b.env.SESSION_KEY = randomBytes(32).toString('hex')
  await b.deny('playlists', {}, {}, 401)
})

test('静置满 15 分钟后过期，有效访问刷新各自的空闲期限', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const a = browser()
  const b = browser(a.env)
  await Promise.all([a.login(), b.login()])
  now += 15 * 60 * 1000 - 1000
  await a.post('playlists')
  now += 1000
  await b.deny('playlists', {}, {}, 401)
  await a.post('playlists')
  now += 15 * 60 * 1000
  await a.deny('create', { name: '新歌单', privacy: 10 }, {}, 401)
  assert.deepEqual(a.writes, [])
})

test('即使持续访问，扫码登录满 2 小时后也不能读写', async (t) => {
  const start = Date.now()
  let now = start
  t.mock.method(Date, 'now', () => now)
  const b = browser()
  await b.login()
  for (let minute = 10; minute < 120; minute += 10) {
    now = start + minute * 60000
    await b.post('playlists')
  }
  now = start + 120 * 60000 - 1000
  await b.post('playlists')
  now += 1000
  await b.deny('playlists', {}, {}, 401)
  await b.deny('create', { name: '新歌单', privacy: 10 }, {}, 401)
  assert.deepEqual(b.writes, [])
})

test('上游错误不会泄漏身份凭证', async () => {
  const b = browser()
  await b.login()
  b.api.user_playlist = () => {
    throw new Error('MUSIC_U=login-secret; __csrf=csrf-secret')
  }
  await b.deny('playlists', {}, {}, 502)
})

test('推荐只允许正确的登录会话和有效 ID，访客不能用它查询歌曲', async () => {
  const b = browser()
  const methods = ['similar', 'related', 'popular']
  for (const method of methods) await b.deny(method, { id: 1 }, {}, 401)
  await b.deny('tracks', { id: 1, publicOnly: true }, {}, 401)
  await b.login()
  for (const method of methods) {
    await b.deny(method, { id: 1 }, { 'X-Studio-User': '12' }, 409)
    await b.deny(method, { id: 1 }, { 'X-Studio-Tab': randomUUID() }, 401)
    for (const id of [0, -1, 1.5, true, [2], '01', '1,2', '9007199254740992'])
      await b.deny(method, { id }, {}, 400)
  }
  await b.deny('artists', { id: 5 }, {}, 404)
  assert.deepEqual(b.writes, [])
})

test('推荐只传必要元数据，匿名响应的 Cookie 和拒绝访问都不能改变已登录账号', async () => {
  const b = browser()
  await b.login()
  const fake = {
    id: '123', name: '测试歌曲', url: 'private', album: { id: '61', name: '测试专辑' },
    artists: [{ id: '8', name: '歌手', alias: 'private' }, { name: '合作歌手' }],
  }
  const expected = {
    id: 123, name: '测试歌曲', artist: '歌手 / 合作歌手', artists: [{ id: 8, name: '歌手' }],
    creditsIncomplete: true, albumId: 61, album: '测试专辑', cover: '',
  }
  const guestCookies = ['MUSIC_U=visitor', '__csrf=visitor']
  b.api.simi_song = (query) => {
    assert.deepEqual(query, { id: 3, limit: 40, cookie: {} })
    return ok({ songs: [null, { id: -3 }, { ...fake, id: 3 }, fake, fake] }, guestCookies)
  }
  assert.deepEqual(await b.post('similar', { id: '3', limit: 200, uid: 42 }), { songs: [expected] })
  b.api.artist_top_song = ({ cookie }) => {
    assert.deepEqual(cookie, {})
    return ok({ songs: [{ ...fake, album: null, al: fake.album, ar: fake.artists }] })
  }
  assert.deepEqual(await b.post('popular', { id: 8 }), { songs: [expected] })
  b.api.simi_playlist = ({ cookie }) => {
    assert.deepEqual(cookie, {})
    return ok({ playlists: [
      { id: '20', privacy: 0, name: '名称', tags: ['摇滚'], creator: { nickname: '姓名' } },
      { id: 20 }, { id: 21, privacy: 10 }, { id: 22, private: true }, { id: 0 },
    ] })
  }
  assert.deepEqual(await b.post('related', { id: 3 }), { playlists: [{ id: 20 }] })
  for (const code of [301, 401, 403, 404]) {
    b.api.simi_playlist = () => ok({ code }, guestCookies)
    assert.deepEqual(await b.post('related', { id: 3 }), { playlists: [] })
  }
  b.api.simi_song = () => ok({ songs: null })
  assert.deepEqual(await b.post('similar', { id: 3 }), { songs: [] })
  b.api.simi_song = () => ok({ songs: {} })
  await b.deny('similar', { id: 3 }, {}, 502)
  b.api.simi_song = () => ok({ code: 509 })
  await b.deny('similar', { id: 3 }, {}, 429)
  assert.equal((await b.post('playlists')).playlists[0].id, 7)
  assert.deepEqual(b.writes, [])
})

test('专辑筛选只返回专辑标签和艺人名称，保留单曲原有艺人', async () => {
  const b = browser()
  await b.login()
  const album = {
    id: 81, name: ' 电影原声 ', type: '专辑', subType: '录音室版',
    artist: { name: 'Various Artists', accountId: 17 },
    artists: [{ name: ' 群星 ', id: 2 }, null, { name: ' ' }, { name: '乐团' }],
    description: 'private', user: { nickname: 'private' }, subscribed: true,
  }
  b.api.album = () => ok({ album, songs: [{ id: 3, name: '单曲', ar: [{ id: 9, name: '歌手' }] }] })
  const result = await b.post('album', { id: 81 })
  assert.deepEqual(result.album, {
    name: '电影原声', type: '专辑', subType: '录音室版',
    artist: 'Various Artists', artists: ['群星', '乐团'],
  })
  assert.equal(result.songs[0].artist, '歌手')
  assert.equal(result.songs[0].albumId, 81)
  assert.doesNotMatch(JSON.stringify(result), /private|subscribed|accountId/)
})

test('专辑标签缺失或格式异常时安全留空，超长字段和艺人列表有上限', async () => {
  const b = browser()
  await b.login()
  for (const album of [undefined, { name: {}, type: 4, subType: [], artist: 'abc', artists: {} }]) {
    b.api.album = () => ok({ songs: [], album })
    assert.deepEqual(await b.post('album', { id: 8 }), {
      songs: [], album: { name: '', type: '', subType: '', artist: '', artists: [] },
    })
  }
  const text = '长'.repeat(300)
  const artist = { name: text }
  b.api.album = () => ok({ songs: [], album: {
    name: text, type: text, subType: text, artist, artists: Array(50).fill(artist),
  } })
  const { album } = await b.post('album', { id: 8 })
  assert.deepEqual(album, {
    name: text.slice(0, 256), type: text.slice(0, 40), subType: text.slice(0, 40),
    artist: text.slice(0, 120), artists: Array(20).fill(text.slice(0, 120)),
  })
})

test('优先使用歌曲发行年和热度，兼容相似歌曲、歌手热门作品和专辑的字段', async () => {
  const b = browser()
  await b.login()
  const album = { publishTime: Date.UTC(1999, 11, 31, 16), name: '跨年专辑' }
  b.api.simi_song = () => ok({ songs: [
    { id: 2, name: '零热度', album, popularity: 0 },
    { id: 3, name: '旧录音', album, publishTime: Date.UTC(1965, 5, 1), popularity: 72.5 },
  ] })
  const similar = await b.post('similar', { id: 1 })
  assert.deepEqual(similar.songs.map(s => [s.releaseYear, s.popularity]), [[2000, 0], [1965, 72.5]])
  assert.ok(!JSON.stringify(similar).includes('publishTime'))
  b.api.artist_top_song = () => ok({ songs: [
    { id: 4, name: '新作', publishTime: Date.UTC(2015, 5), al: album, pop: 0, popularity: 30 },
    { id: 5, name: '备用专辑', publishTime: 0, al: album, pop: 100 },
    { id: 6, name: '备用字段', al: {}, album, pop: -1, popularity: 26 },
  ] })
  const popular = await b.post('popular', { id: 9 })
  assert.deepEqual(popular.songs.map(s => [s.releaseYear, s.popularity]), [
    [2015, 0], [2000, 100], [2000, 26],
  ])
  b.api.album = () => ok({ album, songs: [{ id: 7, name: '专辑曲目', al: {} }] })
  assert.equal((await b.post('album', { id: 3 })).songs[0].releaseYear, 2000)
})

test('缺失或无效的时间和热度不推断为 1970 年或冷门歌曲', async () => {
  const b = browser()
  await b.login()
  const timestamps = [
    undefined, null, 0, -1, -1700000000, 1700000000, Date.UTC(1898, 5),
    Date.now() + 86400000, [Date.UTC(2010, 5)], 'invalid', Date.UTC(2010, 5) + 0.5,
  ]
  const invalid = [undefined, null, -1, 101, true, false, '', ' ', [27], '100%', Number.NaN]
  b.api.simi_song = () => ok({ songs: timestamps.map((publishTime, i) => ({
    id: i + 2, name: '测试', publishTime, pop: invalid[i], popularity: invalid[i],
  })) })
  const { songs } = await b.post('similar', { id: 1 })
  assert.equal(songs.length, timestamps.length)
  for (const song of songs) {
    assert.ok(!('releaseYear' in song))
    assert.ok(!('popularity' in song))
  }
})

test('候选歌手信息缺失、无效或被截断时标记不完整，完整信息不加标记', async () => {
  const b = browser()
  await b.login()
  const singer = { id: 4, name: '歌手' }
  const credits = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: '歌手' + i }))
  b.api.simi_song = () => ok({ songs: [
    { id: 2, name: '无歌手' },
    { id: 3, name: '无效编号', ar: [singer, { id: 0, name: '合作歌手' }] },
    { id: 4, name: '无名称', ar: [singer, { id: 5 }] },
    { id: 5, name: '超出上限', ar: credits },
    { id: 6, name: '完整', ar: credits.slice(0, 20) },
    { id: 7, name: '备用字段', ar: [], artists: [singer] },
  ] })
  const { songs } = await b.post('similar', { id: 1 })
  assert.deepEqual(songs.map(s => s.creditsIncomplete), [true, true, true, true, undefined, undefined])
  assert.equal(songs[3].artists.length, 20)
  assert.deepEqual(songs[5].artists, [singer])
})

test('推荐候选条数和字段有上限，包含失效条目时仍可返回有效结果', async () => {
  const b = browser()
  await b.login()
  const items = Array.from({ length: 90 }, (_, i) => ({
    id: i + 10, name: '歌'.repeat(400), ar: [{ id: 8, name: '歌手' }], privacy: 0,
  }))
  b.api.simi_song = b.api.artist_top_song = () => ok({ songs: items })
  b.api.simi_playlist = () => ok({ playlists: items })
  const { songs } = await b.post('similar', { id: 1 })
  assert.equal(songs.length, 40)
  assert.equal(songs[0].name.length, 256)
  assert.equal((await b.post('popular', { id: 8 })).songs.length, 50)
  assert.equal((await b.post('related', { id: 1 })).playlists.length, 10)
})

test('相似歌单匿名读取并确认公开，私密及未知权限跳过，原歌单可读取且保留失效 ID', async () => {
  const b = browser()
  await b.login()
  let privacy
  let details = 0
  b.api.playlist_detail = ({ cookie }) => {
    assert.deepEqual(cookie, {})
    return ok({ playlist: { privacy, trackIds: [{ id: 13 }, { id: '27' }] } }, ['MUSIC_U=visitor'])
  }
  b.api.song_detail = ({ cookie, ids }) => {
    details++
    assert.deepEqual(cookie, {})
    assert.equal(ids, '13,27')
    return ok({ songs: [{ id: '27', name: '曲目', ar: [{ name: '歌手', id: 5 }] }] })
  }
  const request = { id: 50, offset: 0, limit: 40, publicOnly: true }
  await b.deny('tracks', { ...request, publicOnly: 'false' }, {}, 400)
  for (privacy of [10, '10', null, undefined, false]) {
    await b.deny('tracks', request, {}, 404)
  }
  assert.equal(details, 0)
  privacy = 0
  const visible = await b.post('tracks', request)
  assert.equal(details, 1)
  assert.deepEqual(visible.songs[0].artists, [{ id: 5, name: '歌手' }])
  assert.deepEqual(visible.unavailableIds, [13])
  b.api.playlist_detail = ({ cookie }) => {
    assert.equal(cookie.MUSIC_U, 'login-secret-42')
    return ok({ playlist: { privacy: 10, trackIds: [{ id: 13 }, { id: '27' }] } })
  }
  b.api.song_detail = ({ cookie, ids }) => {
    assert.equal(cookie.MUSIC_U, 'login-secret-42')
    assert.equal(ids, '27')
    return ok({ songs: [] })
  }
  assert.deepEqual(await b.post('tracks', { id: 7, offset: 1 }), {
    songs: [], unavailableIds: [27], nextOffset: 2, total: 2,
  })
})

test('只在匿名核实公开后返回白名单曲风，忽略重复、语种、情绪和自定义文本', async () => {
  const b = browser()
  await b.login()
  const playlist = { privacy: '0', trackIds: [{ id: 11 }], tags: [
    '华语', '爵士', '爵士', '治愈', '跑步', '摇滚', '自定义', 'R&B/Soul', ['民谣'], null,
  ] }
  let details = 0
  b.api.playlist_detail = () => ok({ playlist })
  b.api.song_detail = () => {
    details++
    return ok({ songs: [{ id: 11, name: '候选', publishTime: Date.UTC(2017, 5), pop: 51 }] })
  }
  const query = { id: 7, publicOnly: true }
  const page = await b.post('tracks', query)
  assert.deepEqual(page.styleTags, ['爵士', '摇滚', 'R&B/Soul'])
  assert.equal(page.songs[0].releaseYear, 2017)
  assert.equal(page.songs[0].popularity, 51)
  assert.equal(details, 1)
  assert.ok(!('styleTags' in await b.post('tracks', { id: 7 })))
  playlist.private = true
  await b.deny('tracks', query, {}, 404)
  assert.equal(details, 2)
  playlist.private = false
  playlist.trackIds = []
  assert.deepEqual((await b.post('tracks', query)).styleTags, page.styleTags)
  for (playlist.tags of [undefined, null, '民谣', ['英语', '安静', '摇滚-自定义']]) {
    assert.ok(!('styleTags' in await b.post('tracks', query)))
  }
  assert.equal(details, 2)
  assert.deepEqual(b.writes, [])
})

test('推荐和公开歌单共用短时限流，原歌单与退出不受影响', async (t) => {
  t.mock.method(Date, 'now', () => 420000)
  const b = browser()
  await b.login()
  let calls = 0
  b.api.simi_song = () => { calls++; return ok({ songs: [] }) }
  for (let i = 0; i < 90; i++) await b.post('similar', { id: 13 })
  for (const action of ['similar', 'related', 'popular', 'tracks'])
    await b.deny(action, { id: 7, publicOnly: true }, {}, 429)
  assert.equal(calls, 90)
  assert.equal((await b.post('playlists')).playlists[0].id, 7)
  await b.post('logout')
})

test('排除项仅允许一个指定范围，用户与标签页绑定，不能代查其他账号', async () => {
  const a = browser()
  const b = browser(a.env, { ...user, id: 43 })
  const payload = { scope: 'likes' }
  let reads = 0
  const likes = ({ uid, cookie }) => {
    reads++
    assert.equal(cookie.MUSIC_U, 'login-secret-' + uid)
    return ok({ ids: [uid + 5, String(uid), uid], checkPoint: 'secret-time' })
  }
  a.api.likelist = b.api.likelist = likes
  await a.deny('exclusions', payload, {}, 401)
  await Promise.all([a.login(), b.login()])
  for (const body of [
    {}, { scope: ['likes'] }, { scope: 'all' }, { ...payload, uid: 42 },
    { scope: 'listening', uid: 43 }, { scope: 'albums', offset: 100 },
  ]) await a.deny('exclusions', body, {}, 400)
  await a.deny('exclusions', payload, { 'X-Studio-User': '43' }, 409)
  await a.deny('exclusions', payload, { 'X-Studio-Session': b.token() }, 401)
  assert.equal(reads, 0)
  const results = await Promise.all([a.post('exclusions', payload), b.post('exclusions', payload)])
  assert.deepEqual(results, [42, 43].map(id => ({
    songIds: [id, id + 5], artistIds: [], albumIds: [], partial: false,
  })))
  assert.equal(reads, 2)
  await a.post('logout')
  await a.deny('exclusions', payload, {}, 401)
  assert.deepEqual((await b.post('exclusions', payload)).songIds, [43, 48])
  assert.equal(reads, 3)
})

test('听歌记录只返回排序后的歌曲与歌手 ID，不暴露原始排序、次数、时间或其他信息', async () => {
  const b = browser()
  await b.login()
  b.api.record_recent_song = ({ limit, cookie }) => {
    assert.equal(limit, 100)
    assert.equal(cookie.MUSIC_U, 'login-secret-42')
    return ok({ data: { list: [
      { resourceId: '8', playTime: 98, data: { name: 'private', ar: [{ id: 4 }, { id: '3' }] } },
      { data: { id: 7, artists: [{ id: 4 }] } },
    ] } })
  }
  const rankings = []
  b.api.user_record = ({ uid, type, cookie }) => {
    rankings.push([uid, type, cookie.MUSIC_U])
    if (type === 1) return ok({ weekData: [
      { playCount: 3, song: { id: 7, ar: [{ id: 4 }] } },
      { playCount: 2, song: { id: 6, ar: [{ id: 2, name: 'private' }] } },
    ] })
    return ok({ allData: [
      { playCount: 9, score: 13, song: { id: 5, artists: [{ id: 1, name: 'private' }] } },
      { song: { id: 7, ar: [{ id: '4' }] } },
    ] })
  }
  assert.deepEqual(await b.post('exclusions', { scope: 'listening' }), {
    songIds: [5, 6, 7, 8], artistIds: [1, 2, 3, 4], albumIds: [], partial: false,
  })
  assert.deepEqual(rankings, [[42, 0, 'login-secret-42'], [42, 1, 'login-secret-42']])
  assert.deepEqual(b.writes, [])
})

test('周榜单独可读时保留有效 ID，排名和参与歌手都受限，授权和限流失败不降级', async () => {
  const b = browser()
  await b.login()
  const payload = { scope: 'listening' }
  b.api.record_recent_song = () => ok({ data: { list: [{ resourceId: 3000, data: { id: 0 } }] } })
  const weekData = Array.from({ length: 1001 }, (_, i) => ({ song: {
    id: i + 1, ar: Array.from({ length: 21 }, (_, j) => ({ id: j + 1 })),
  } }))
  b.api.user_record = ({ type }) => type === 1 ? ok({ weekData }) : ok({ allData: null })
  const data = await b.post('exclusions', payload)
  assert.equal(data.partial, true)
  assert.equal(data.songIds.length, 1001)
  assert.ok(!data.songIds.includes(1001))
  assert.ok(data.songIds.includes(3000))
  assert.equal(data.artistIds.length, 20)
  for (const [code, status] of [[509, 429], [301, 401]]) {
    b.api.user_record = ({ type }) => type === 1 ? ok({ code }) : ok({ allData: [] })
    await b.deny('exclusions', payload, {}, status)
  }
})

test('听歌记录部分缺失会提示，全部不可读时报错，会话失效或限流时停止查询', async () => {
  const b = browser()
  await b.login()
  const payload = { scope: 'listening' }
  let rankReads = 0
  b.api.user_record = () => {
    rankReads++
    return ok({ allData: [{ song: { id: 12, ar: [{ id: 20 }] } }] })
  }
  for (const [code, status] of [[301, 401], [401, 401], [509, 429], [429, 429]]) {
    b.api.record_recent_song = () => ok({ code })
    await b.deny('exclusions', payload, {}, status)
  }
  assert.equal(rankReads, 0)
  b.api.record_recent_song = () => { throw new Error('MUSIC_U=login-secret') }
  assert.deepEqual(await b.post('exclusions', payload), {
    songIds: [12], artistIds: [20], albumIds: [], partial: true,
  })
  b.api.user_record = () => ok({ allData: null })
  await b.deny('exclusions', payload, {}, 502)
  b.api.record_recent_song = () => ok({ data: { list: [{ resourceId: 30 }] } })
  assert.deepEqual(await b.post('exclusions', payload), {
    songIds: [30], artistIds: [], albumIds: [], partial: true,
  })
  b.api.user_record = () => ok({ code: 429 })
  await b.deny('exclusions', payload, {}, 429)
})

test('收藏专辑按实际页长翻页，去重并只返回 ID，重复页或截断会标记不完整', async () => {
  const b = browser()
  await b.login()
  const payload = { scope: 'albums' }
  const offsets = []
  b.api.album_sublist = ({ offset, limit, cookie }) => {
    assert.equal(cookie.MUSIC_U, 'login-secret-42')
    assert.equal(limit, 100)
    offsets.push(offset)
    return ok(offset === 0
      ? { data: [{ id: 9, name: 'private' }, { id: '8' }], hasMore: true }
      : { data: [{ id: 8 }, { id: 4 }], hasMore: false })
  }
  assert.deepEqual(await b.post('exclusions', payload), {
    songIds: [], artistIds: [], albumIds: [4, 8, 9], partial: false,
  })
  assert.deepEqual(offsets, [0, 2])
  b.api.album_sublist = () => ok({ data: [{ id: 1 }], more: true })
  assert.equal((await b.post('exclusions', payload)).partial, true)
  b.api.album_sublist = ({ offset }) => ok({ data: [{ id: offset + 1 }], count: 10000 })
  const truncated = await b.post('exclusions', payload)
  assert.equal(truncated.partial, true)
  assert.equal(truncated.albumIds.length, 10)
  b.api.album_sublist = () => ok({ data: null })
  await b.deny('exclusions', payload, {}, 502)
})

test('排除项拒绝异常 ID，区分空列表与失败，读取限流不占用其他功能额度', async (t) => {
  t.mock.method(Date, 'now', () => 720000)
  const b = browser()
  await b.login()
  const payload = { scope: 'likes' }
  b.api.likelist = () => ok({ ids: [0, -1, '0003', true, [4], 1.5, '9007199254740992', '7'] })
  assert.deepEqual(await b.post('exclusions', payload), {
    songIds: [7], artistIds: [], albumIds: [], partial: true,
  })
  b.api.likelist = () => ok({})
  await b.deny('exclusions', payload, {}, 502)
  b.api.likelist = () => ok({ ids: [] })
  for (let i = 0; i < 10; i++)
    assert.equal((await b.post('exclusions', payload)).partial, false)
  await b.deny('exclusions', { scope: 'albums' }, {}, 429)
  assert.equal((await b.post('playlists')).playlists[0].id, 7)
  await b.post('logout')
})

test('实际 Worker 入口与请求适配器只访问固定接口，隔离浏览器与上游凭证', async (t) => {
  // The transport is mocked before the first request. No account, network
  // connection, real authentication material or external write is needed.
  const env = { SESSION_KEY: randomBytes(32).toString('hex') }
  const tab = randomUUID()
  const calls = []
  const identityUrl = 'https://music.163.com/weapi/w/nuser/account/get'
  const detailUrl = 'https://interface.music.163.com/eapi/v6/playlist/detail'
  const writeUrl = 'https://interface.music.163.com/eapi/playlist/manipulate/tracks'
  const fake = new Map([
    ['https://interface.music.163.com/eapi/login/qrcode/unikey', { code: 200, unikey: 'fake-key' }],
    ['https://interface.music.163.com/eapi/login/qrcode/client/login', { code: 803 }],
    [identityUrl, {
      code: 200, profile: { userId: 42, nickname: '测试用户', phone: 'not-for-client' },
    }],
    ['https://music.163.com/weapi/user/playlist', { code: 200, playlist: [] }],
    ['https://music.163.com/weapi/v1/discovery/simiSong', { code: 200, songs: [] }],
    ['https://music.163.com/weapi/discovery/simiPlaylist', { code: 200, playlists: [] }],
    ['https://music.163.com/weapi/artist/top/song', { code: 200, songs: [] }],
    ['https://music.163.com/weapi/play-record/song/list', { code: 200, data: { list: [] } }],
    ['https://music.163.com/weapi/v1/play/record', { code: 200, allData: [], weekData: [] }],
    ['https://interface.music.163.com/eapi/song/like/get', { code: 200, ids: [] }],
    ['https://music.163.com/weapi/album/sublist', { code: 200, data: [] }],
    ['https://music.163.com/weapi/playlist/create', { code: 200, id: 50 }],
    [writeUrl, { code: 200 }],
  ])
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    const headers = new Headers(options.headers)
    assert.equal(headers.has('x-studio-session'), false)
    assert.equal(headers.has('x-studio-user'), false)
    assert.equal(headers.has('x-studio-tab'), false)
    assert.equal(headers.has('cf-connecting-ip'), false)
    assert.equal(headers.has('origin'), false)
    assert.doesNotMatch(headers.get('cookie'), /unrelated/)
    if (url.includes('/discovery/') || url.endsWith('/artist/top/song'))
      assert.doesNotMatch(headers.get('cookie'), /MUSIC_U|MUSIC_A|__csrf|deviceId/)
    else if (calls.length >= 2) assert.match(headers.get('cookie'), /MUSIC_U=fake-login/)
    const data = fake.get(url)
    assert.ok(data)
    calls.push(url)
    if (url === writeUrl && fake.has(detailUrl)) {
      const { playlist } = fake.get(detailUrl)
      playlist.trackIds.push({ id: 6 })
      playlist.trackCount++
    }
    const res = Response.json(data)
    if (data.code === 803) {
      res.headers.append('Set-Cookie', 'MUSIC_U=fake-login; HttpOnly; Path=/')
      res.headers.append('Set-Cookie', 'unrelated=fake-extra; Path=/')
    }
    return res
  })
  let session = ''
  async function invoke(action, input = {}) {
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Origin': origin,
      'X-Studio-Tab': tab,
      'X-Studio-User': '42',
      'CF-Connecting-IP': '192.0.2.3',
    })
    if (session) headers.set('X-Studio-Session', session)
    const res = await worker.fetch(new Request(server + '/api/' + action, {
      method: 'POST', headers, body: JSON.stringify(input),
    }), env)
    assert.equal(res.status, 200)
    session = res.headers.get('x-studio-session')
    assert.ok(session)
    const data = await res.json()
    assert.doesNotMatch(JSON.stringify([data, ...res.headers]), /fake-login|fake-extra|not-for-client/)
    return data
  }
  assert.match((await invoke('qr')).image, /^data:image\/svg\+xml;base64,/)
  assert.deepEqual(await invoke('check'), { code: 803, user })
  assert.deepEqual(await invoke('playlists'), { playlists: [] })
  assert.deepEqual(await invoke('similar', { id: 30 }), { songs: [] })
  assert.deepEqual(await invoke('related', { id: 30 }), { playlists: [] })
  assert.deepEqual(await invoke('popular', { id: 25 }), { songs: [] })
  for (const scope of ['listening', 'likes', 'albums']) {
    assert.deepEqual(await invoke('exclusions', { scope }), {
      songIds: [], artistIds: [], albumIds: [], partial: false,
    })
  }
  assert.deepEqual(await invoke('create', { name: '测试歌单', privacy: 10 }), { id: 50 })
  assert.deepEqual(await invoke('add', { id: 50, ids: [1, 5] }), {})
  const rankingUrl = 'https://music.163.com/weapi/v1/play/record'
  assert.deepEqual(calls, [...fake.keys()].flatMap(url => url === rankingUrl ? [url, url] : [url]))
  const previous = calls.length
  fake.set(detailUrl, { code: 200, playlist: {
    id: 70, name: '本人的歌单', privacy: 10, userId: 42, specialType: 0,
    trackCount: 1, trackIds: [{ id: 5 }], description: 'not-for-client',
  } })
  assert.deepEqual(await invoke('inspect', { id: 70 }), { id: 70, name: '本人的歌单', private: true, ids: [5] })
  assert.deepEqual(await invoke('append', { id: 70, ids: [5, 6], confirm: true }),
    { id: 70, added: 1, skipped: 1 })
  assert.deepEqual(calls.slice(previous), [identityUrl, detailUrl, identityUrl, detailUrl, writeUrl, detailUrl])
  assert.deepEqual(await invoke('logout'), {})
  assert.equal(session, 'clear')
})
