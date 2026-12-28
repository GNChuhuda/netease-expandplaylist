import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { handleWorker } from '../worker/index.mjs'
import { pagesOrigin } from '../worker/online.mjs'

const ok = (data, cookie = []) => ({ status: 200, body: { code: 200, ...data }, cookie })

// Use one shared upstream, one Worker secret and a different in-memory
// session per visitor. No network calls or real QR codes are involved.
function studio() {
  const env = { SESSION_KEY: randomBytes(32).toString('hex') }
  const devices = new Map()
  const writes = []
  const account = (cookie) => devices.get(cookie.deviceId)
  const upstream = {
    login_qr_key({ cookie }) {
      const id = devices.size + 1
      devices.set(cookie.deviceId, id)
      return ok({ data: { unikey: 'qr-' + id } })
    },
    login_qr_create({ cookie, key }) {
      const id = account(cookie)
      assert.equal(key, 'qr-' + id)
      return ok({ data: { qrimg: 'mock-' + id } })
    },
    login_qr_check({ cookie, key }) {
      const id = account(cookie)
      assert.equal(key, 'qr-' + id)
      return ok({ code: 803 }, ['MUSIC_U=mock-' + id])
    },
    login_status({ cookie }) {
      const id = account(cookie)
      assert.equal(cookie.MUSIC_U, 'mock-' + id)
      return ok({ data: { profile: { userId: id, nickname: '用户' + id } } })
    },
    user_playlist({ cookie, uid }) {
      assert.equal(cookie.MUSIC_U, 'mock-' + uid)
      return ok({ playlist: [{ id: 100 + uid, userId: uid, name: '来源' + uid }] })
    },
    playlist_create({ cookie, name, privacy }) {
      const id = account(cookie)
      assert.equal(cookie.MUSIC_U, 'mock-' + id)
      assert.equal(name, '目标' + id)
      assert.equal(privacy, 10)
      return ok({ id: 200 + id })
    },
    playlist_tracks({ cookie, pid, tracks }) {
      writes.push([cookie.MUSIC_U, pid, tracks])
      return ok({})
    },
  }
  function visitor(ip = '192.0.2.1') {
    const tab = randomUUID()
    let session = ''
    let user
    return async (method, data = {}, expected = 200) => {
      const req = new Request('https://worker.example/api/' + method, {
        method: 'POST',
        headers: {
          origin: pagesOrigin,
          'content-type': 'application/json',
          'cf-connecting-ip': ip,
          'x-studio-tab': tab,
          ...(session && { 'x-studio-session': session }),
          ...(user && { 'x-studio-user': String(user.id) }),
        },
        body: JSON.stringify(data),
      })
      const res = await handleWorker(req, env, upstream)
      assert.equal(res.status, expected, method)
      const value = await res.json()
      const next = res.headers.get('x-studio-session')
      if (next === 'clear') {
        session = ''
        user = undefined
      } else if (next) session = next
      if (method === 'check') user = value.user
      return value
    }
  }
  return { upstream, visitor, writes }
}

test('同一网络 12 个账号交错登录、创建和追加，部分账号退出后其余仍可写入', async (t) => {
  t.mock.method(Date, 'now', () => 60000)
  const { upstream, visitor, writes } = studio()
  const tabs = Array.from({ length: 12 }, () => visitor())
  // Hold all login confirmations until every visitor has arrived. Then
  // deliver them in reverse QR order without relying on timer scheduling.
  const approve = upstream.login_qr_check
  const pending = []
  upstream.login_qr_check = (args) => new Promise((resolve) => {
    pending.push({ key: Number(args.key.slice(3)), result: approve(args), resolve })
    if (pending.length === tabs.length) {
      for (const item of pending.sort((a, b) => b.key - a.key)) item.resolve(item.result)
    }
  })
  const users = await Promise.all(tabs.map(async (post) => {
    const { image } = await post('qr')
    const { user } = await post('check')
    assert.equal(image, 'mock-' + user.id)
    return { post, id: user.id }
  }))
  assert.equal(new Set(users.map(({ id }) => id)).size, tabs.length)
  await Promise.all(users.map(async ({ post, id }) => {
    const { playlists } = await post('playlists')
    assert.deepEqual(playlists.map((p) => p.id), [100 + id])
    const created = await post('create', { name: '目标' + id, privacy: 10 })
    assert.equal(created.id, 200 + id)
    await post('add', { id: 200 + (id % tabs.length) + 1, ids: [id] }, 403)
    await post('add', { id: created.id, ids: [id] })
  }))
  await Promise.all(users.map(async ({ post, id }) => {
    if (id % 2) {
      await post('logout')
      await post('playlists', {}, 401)
    } else {
      await post('add', { id: 200 + id, ids: [1000 + id] })
      assert.equal((await post('session')).user.id, id)
    }
  }))
  for (const { id } of users) {
    const expected = [['mock-' + id, 200 + id, String(id)]]
    if (id % 2 === 0) expected.push(['mock-' + id, 200 + id, String(1000 + id)])
    assert.deepEqual(writes.filter(([, pid]) => pid === 200 + id), expected)
  }
  assert.equal(writes.length, 18)
})

test('同一实例共享出口每分钟第 19 次取码会限流，不影响已登录用户的读写', async (t) => {
  let now = 120000
  t.mock.method(Date, 'now', () => now)
  const { visitor } = studio()
  const active = visitor()
  await active('qr')
  await active('check')
  await Promise.all(Array.from({ length: 17 }, () => visitor()('qr')))
  const waiting = visitor()
  await waiting('qr', {}, 429)
  await visitor('192.0.2.2')('qr')
  assert.equal((await active('playlists')).playlists[0].id, 101)
  await active('create', { name: '目标1', privacy: 10 })
  await active('add', { id: 201, ids: [1] })
  now += 60000
  await waiting('qr')
})
