const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createApp } = require('./server')

const ok = (body, cookie = []) => ({
  status: 200,
  body: { code: 200, ...body },
  cookie,
})
const profile = {
  userId: 42,
  nickname: '小明',
  avatarUrl: 'http://example.test/avatar',
}
const user = { id: 42, name: '小明', avatar: 'https://example.test/avatar' }
const image = 'data:image/png;base64,AA=='

async function fixture(t) {
  const api = {
    login_qr_key: () =>
      ok({ data: { unikey: 'qr-secret' } }, ['deviceId=some-device; Path=/']),
    login_qr_create: ({ key, qrimg }) => {
      assert.equal(key, 'qr-secret')
      assert.equal(qrimg, true)
      return ok({ data: { qrimg: image } })
    },
    login_qr_check: ({ key, cookie }) => {
      assert.equal(key, 'qr-secret')
      assert.equal(cookie.deviceId, 'some-device')
      return ok({ code: 803 }, [
        'MUSIC_U=login-secret%3D; Path=/; HttpOnly',
        '__csrf=csrf-secret; Path=/',
      ])
    },
    login_status: ({ cookie }) => {
      assert.equal(cookie.MUSIC_U, 'login-secret=')
      assert.equal(cookie.__csrf, 'csrf-secret')
      return { status: 200, body: { data: { code: 200, profile } } }
    },
  }
  const server = createApp(api).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  let cookie = ''
  async function post(method, data = {}, status = 200, headers = {}) {
    const response = await fetch(`${base}/api/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie,
        origin: base,
        ...headers,
      },
      body: JSON.stringify(data),
    })
    const text = await response.text()
    const setCookie = response.headers.get('set-cookie') || ''
    assert.doesNotMatch(text + setCookie, /secret|MUSIC_U|__csrf|some-device/)
    assert.equal(response.status, status, text)
    if (setCookie) {
      assert.match(setCookie, /HttpOnly/)
      assert.match(setCookie, /SameSite=Strict/)
      cookie = setCookie.split(';')[0]
    }
    return JSON.parse(text)
  }
  async function login() {
    assert.deepEqual(await post('qr'), { image })
    assert.deepEqual(await post('check'), { code: 803, user })
  }
  return { api, post, login, getCookie: () => cookie }
}

test('QR status, session rotation, isolation, and logout', async (t) => {
  const { api, post, getCookie } = await fixture(t)
  assert.deepEqual(await post('session'), { user: null })
  await post('playlists', {}, 401)
  const approved = api.login_qr_check
  await post('qr')
  const pending = getCookie()
  for (const code of [801, 802]) {
    api.login_qr_check = () => ok({ code })
    assert.deepEqual(await post('check'), { code })
  }
  api.login_qr_check = approved
  assert.deepEqual(await post('check'), { code: 803, user })
  const loggedIn = getCookie()
  assert.notEqual(loggedIn, pending)
  assert.deepEqual(await post('session'), { user })
  assert.deepEqual(await post('session', {}, 200, { cookie: pending }), {
    user: null,
  })
  await post('logout')
  assert.deepEqual(await post('session', {}, 200, { cookie: loggedIn }), {
    user: null,
  })
  api.login_qr_check = () => ok({ code: 800 })
  await post('qr')
  assert.deepEqual(await post('check'), { code: 800 })
  assert.deepEqual(await post('session'), { user: null })
  api.login_qr_check = () => ok({})
  await post('qr')
  await post('check', {}, 502)
})

test('rejects cross-origin requests and invalid API parameters', async (t) => {
  const { login, post } = await fixture(t)
  await post('qr', {}, 403, { origin: 'https://example.test' })
  await post('qr', {}, 400, { 'Content-Type': 'text/plain' })
  await login()
  await post('album', { id: '3&uid=4' }, 400)
  await post('tracks', { id: 7, offset: -1 }, 400)
  await post('tracks', { id: 7, limit: 1001 }, 400)
  await post('create', { name: '  ', privacy: 10 }, 400)
  await post('create', { name: '歌单', privacy: 20 }, 400)
  await post('create', { name: '歌单', privacy: 10 }, 409, {
    'X-Studio-User': '99',
  })
  assert.deepEqual(await post('session'), { user })
})

test('loads every playlist page and accounts for missing tracks', async (t) => {
  const { api, login, post } = await fixture(t)
  await login()
  api.user_playlist = ({ uid, offset, cookie }) => {
    assert.equal(uid, 42)
    assert.equal(cookie.MUSIC_U, 'login-secret=')
    if (offset === 0) {
      return ok({
        playlist: [
          { id: 1, userId: 42, name: '我的', privacy: 10, trackCount: 3 },
        ],
        more: true,
      })
    }
    assert.equal(offset, 1)
    return ok({
      playlist: [
        { id: 2, creator: { nickname: '小青', userId: 9 }, name: '收藏' },
      ],
      more: false,
    })
  }
  assert.deepEqual((await post('playlists')).playlists, [
    {
      id: 1,
      owned: true,
      private: true,
      name: '我的',
      count: 3,
      cover: '',
      creator: '',
    },
    {
      id: 2,
      owned: false,
      private: false,
      name: '收藏',
      count: 0,
      cover: '',
      creator: '小青',
    },
  ])
  let reads = 0
  api.playlist_detail = () => {
    reads++
    return ok({ playlist: { trackIds: [{ id: 5 }, { id: 6 }, { id: 7 }] } })
  }
  const album = { id: 11, name: '专辑', picUrl: 'http://example.test/cover' }
  api.song_detail = ({ ids }) =>
    ok({
      songs: [
        {
          id: ids === '5,6' ? 6 : 7,
          name: '单曲',
          al: album,
          ar: [{ name: '歌手' }],
        },
      ],
    })
  const song = {
    id: 6,
    name: '单曲',
    artist: '歌手',
    albumId: 11,
    album: '专辑',
    cover: 'https://example.test/cover',
  }
  assert.deepEqual(await post('tracks', { id: 1, limit: 2, offset: 0 }), {
    songs: [song],
    total: 3,
    nextOffset: 2,
  })
  assert.deepEqual(await post('tracks', { id: 1, limit: 2, offset: 2 }), {
    songs: [{ ...song, id: 7 }],
    total: 3,
    nextOffset: 3,
  })
  assert.equal(reads, 1)
  api.playlist_detail = () =>
    ok({ playlist: { trackIds: [null, { id: 0 }, { id: 7 }] } })
  assert.deepEqual(await post('tracks', { id: 2, limit: 2 }), {
    songs: [],
    total: 3,
    nextOffset: 2,
  })
  api.album = () =>
    ok({ album, songs: [{ id: 6, name: '单曲', artists: [{ name: '歌手' }] }] })
  assert.deepEqual(await post('album', { id: 11 }), {
    songs: [song], album: { name: '专辑', type: '', subType: '', artist: '', artists: [] },
  })
})

test('album exposes only the requested catalog labels and artist names', async (t) => {
  const { api, login, post } = await fixture(t)
  await login()
  api.album = () => ok({
    songs: [],
    album: {
      name: ' 演出 第1期 ', type: '专辑', subType: '现场版', description: 'secret',
      artist: { name: '节目组', userId: 5 }, artists: [{ name: ' 群星 ' }, null, { id: 7 }],
    },
  })
  assert.deepEqual(await post('album', { id: 11 }), {
    songs: [],
    album: { name: '演出 第1期', type: '专辑', subType: '现场版', artist: '节目组', artists: ['群星'] },
  })
  api.album = () => ok({ songs: [] })
  assert.deepEqual(await post('album', { id: 11 }), {
    songs: [], album: { name: '', type: '', subType: '', artist: '', artists: [] },
  })
})

test('only adds to newly created playlists and checks nested error codes', async (t) => {
  const { api, login, post } = await fixture(t)
  await login()
  api.playlist_create = ({ name, privacy }) => {
    assert.equal(privacy, 10)
    assert.equal(name, '新歌单')
    return ok({ playlist: { id: 89 } })
  }
  assert.deepEqual(await post('create', { name: ' 新歌单 ', privacy: 10 }), {
    id: 89,
  })
  await post('add', { id: 90, ids: [5] }, 403)
  await post('add', { id: 89, ids: Array(101).fill(1) }, 400)
  const batch = { id: 89, ids: [5, 7] }
  api.playlist_tracks = ({ pid, op, tracks }) => {
    assert.deepEqual({ pid, op, tracks }, { pid: 89, op: 'add', tracks: '5,7' })
    return { status: 200, body: ok({}) }
  }
  await post('add', batch)
  api.playlist_tracks = () => ({ status: 200, body: ok({ code: 512 }) })
  await post('add', batch, 502)
  api.playlist_tracks = () => ({ status: 200, body: {} })
  await post('add', batch, 502)
  api.playlist_tracks = () => {
    throw { status: 502, body: { msg: 'login-secret' } }
  }
  await post('add', batch, 502)
  api.playlist_tracks = () => ({ status: 200, body: { code: 301 } })
  await post('add', batch, 401)
  assert.deepEqual(await post('session'), { user: null })
})

test('only serves web assets, never local source files or cross-origin API calls', async (t) => {
  const { post } = await fixture(t)
  await post('session', {}, 403, { 'sec-fetch-site': 'cross-site' })
  const service = createApp({}).listen(0, '127.0.0.1')
  await once(service, 'listening')
  t.after(() => service.close())
  const base = `http://127.0.0.1:${service.address().port}`
  assert.match(await (await fetch(base)).text(), /studio\.mjs/)
  for (const path of ['/package.json', '/studio/server.js', '/.git/config']) {
    assert.equal((await fetch(base + path)).status, 404)
  }
})

test('the bundled client sends requests only to NetEase, without redirects or metadata in URLs', async (t) => {
  const api = require('./api')
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url, settings) => {
    const parsed = new URL(url)
    assert.equal(parsed.protocol, 'https:')
    assert.ok(
      ['music.163.com', 'interface.music.163.com'].includes(parsed.hostname),
    )
    assert.equal(parsed.search, '')
    assert.equal(settings.redirect, 'error')
    assert.equal(settings.method, 'POST')
    assert.doesNotMatch(url, /test-only-credential/)
    urls.push(url)
    return Response.json({ code: 200 })
  })
  const cookie = { MUSIC_U: 'test-only-credential' }
  await api.user_playlist({ cookie, uid: 42 })
  await api.playlist_detail({ cookie, id: 12 })
  await api.song_detail({ cookie, ids: '10,11' })
  await api.album({ cookie, id: 99 })
  await api.playlist_create({ cookie, name: '测试', privacy: 10 })
  await api.playlist_tracks({ cookie, tracks: '10,11', pid: 6 })
  assert.equal(urls.length, 6)
})
