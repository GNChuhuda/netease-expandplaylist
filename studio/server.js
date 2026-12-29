const path = require('node:path')
const { randomBytes } = require('node:crypto')
const express = require('express')
const { Cookie } = require('tough-cookie')
const decode = require('safe-decode-uri-component')
const albumInfo = require('../worker/album.cjs')

class StudioError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function requireInput(valid, message = '请求参数不正确') {
  if (!valid) throw new StudioError(400, message)
}

function isId(id) {
  return (
    (typeof id === 'number' || typeof id === 'string') &&
    /^[1-9]\d*$/.test(id) &&
    Number.isSafeInteger(Number(id))
  )
}

function verified(value, message = '网易云返回的数据不完整，请稍后重试') {
  if (!value) throw new StudioError(502, message)
  return value
}

function imageUrl(url) {
  return typeof url === 'string' ? url.replace(/^http:\/\//, 'https://') : ''
}

function songInfo(song, album) {
  const record = song.al || song.album || album
  return {
    id: song.id,
    name: song.name || '未知歌曲',
    artist: (song.ar || song.artists || []).map((a) => a.name).join(' / '),
    albumId: record?.id || null,
    album: record?.name || '',
    cover: imageUrl(record?.picUrl || album?.picUrl),
  }
}

// The Node API returns Set-Cookie values, including attributes like Path.
// Only send the name/value pairs back to NetEase. Never proxy cookies to the UI.
function updateCookies(jar, cookies) {
  for (const line of cookies || []) {
    const parsed = Cookie.parse(line)
    if (parsed && parsed.key !== '__proto__') {
      if (parsed.value) jar[parsed.key] = decode(parsed.value)
      else delete jar[parsed.key]
    }
  }
}

async function call(api, method, cookie, params = {}) {
  let answer
  try {
    answer = await api[method]({ ...params, cookie: { ...cookie } })
  } catch (error) {
    // Keep upstream exceptions and request headers out of UI responses.
    answer = error
  }
  // playlist_tracks wraps a successful response in an extra { status, body }.
  const body = answer?.body?.body || answer?.body
  const code = Number(body?.code ?? body?.data?.code ?? answer?.status)
  if (code === 301 || code === 401) {
    throw new StudioError(401, '登录已过期，请重新扫码')
  }
  if (code === 429 || code === 509) {
    throw new StudioError(429, '请求太频繁，请稍后重试')
  }
  if (method === 'album' && code === 404) {
    throw new StudioError(404, '专辑已下架或不存在')
  }
  if (method === 'login_qr_check') {
    verified(
      [800, 801, 802, 803].includes(code),
      '无法查询扫码状态，请重新获取二维码',
    )
    updateCookies(cookie, answer.cookie)
    return { code }
  }
  if (
    code !== 200 ||
    !body ||
    answer.status !== 200 ||
    (method === 'playlist_tracks' && Number(body.code) !== 200)
  ) {
    const reason = {
      400: '网易云未接受本次请求，请检查输入内容',
      403: '网易云拒绝了访问，请检查歌单权限',
      404: '找不到对应的网易云内容',
      512: '网易云未能添加这些歌曲，请查看新歌单',
    }[code]
    throw new StudioError(502, reason || '网易云请求失败，请检查网络后重试')
  }
  updateCookies(cookie, answer.cookie)
  return body
}

async function readPlaylists(request, uid) {
  const playlists = []
  const seen = new Set()
  let offset = 0
  while (true) {
    const page = await request('user_playlist', { uid, limit: 100, offset })
    verified(Array.isArray(page.playlist))
    const start = playlists.length
    for (const item of page.playlist) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      playlists.push({
        id: item.id,
        name: item.name,
        cover: imageUrl(item.coverImgUrl),
        count: item.trackCount || 0,
        owned: Number(item.userId ?? item.creator?.userId) === Number(uid),
        creator: item.creator?.nickname || '',
        private: Number(item.privacy) === 10,
      })
    }
    if (!page.more) return { playlists }
    verified(playlists.length > start, '读取歌单列表失败，请刷新重试')
    offset += page.playlist.length
  }
}

async function readTracks(request, session, { id, offset = 0, limit = 500 }) {
  requireInput(isId(id))
  requireInput(Number.isSafeInteger(offset) && offset >= 0)
  requireInput(Number.isInteger(limit) && limit > 0 && limit <= 1000)
  // Reuse a snapshot across pages so edits on the phone cannot move the cursor.
  if (!offset || session.source?.id !== id) {
    const { playlist } = await request('playlist_detail', { id })
    verified(Array.isArray(playlist?.trackIds))
    session.source = { id, ids: playlist.trackIds.map((track) => track?.id) }
  }
  const total = session.source.ids.length
  // Unavailable IDs still occupy a position in the source playlist.
  const nextOffset = Math.min(offset + limit, total)
  const ids = session.source.ids.slice(offset, nextOffset).filter(isId)
  if (!ids.length) return { songs: [], total, nextOffset }
  const { songs } = await request('song_detail', { ids: ids.join(',') })
  verified(Array.isArray(songs))
  const byId = new Map(
    songs.filter(Boolean).map((song) => [Number(song.id), song]),
  )
  return {
    songs: ids
      .map((songId) => byId.get(Number(songId)))
      .filter(Boolean)
      .map((song) => songInfo(song)),
    total,
    nextOffset,
  }
}

function createApp(api) {
  const app = express()
  const sessions = new Map()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    const port = req.socket.localPort
    const host = req.headers.host
    const origin = req.headers.origin
    if (
      ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host) ||
      (origin && origin !== `http://${host}`) ||
      (req.headers['sec-fetch-site'] === 'cross-site' &&
        req.path.startsWith('/api/'))
    ) {
      return res.status(403).json({ message: '请通过本机页面访问' })
    }
    res.set({
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    })
    next()
  })
  app.use(express.static(path.join(__dirname, '..', 'docs')))
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'POST' || !req.is('application/json')) {
      return res.status(400).json({ message: '请使用 JSON 格式发送 POST 请求' })
    }
    next()
  })
  app.use('/api', express.json({ limit: '16kb' }))

  const cookieOptions = { path: '/api', sameSite: 'strict', httpOnly: true }
  app.post('/api/:method', async (req, res, next) => {
    const sid = req.headers.cookie?.match(
      /(?:^|;\s*)studio=([a-f0-9]{64})(?:;|$)/,
    )?.[1]
    const state = sessions.get(sid)
    const setSession = (data, ttl) => {
      sessions.delete(sid)
      const token = randomBytes(32).toString('hex')
      sessions.set(token, data)
      setTimeout(() => sessions.delete(token), ttl).unref()
      res.cookie('studio', token, cookieOptions)
    }
    const clearSession = () => {
      sessions.delete(sid)
      res.clearCookie('studio', cookieOptions)
    }
    try {
      const { method } = req.params
      if (method === 'session') return res.json({ user: state?.user || null })
      // A different tab may have signed in while this one was previewing songs.
      const expectedUser = req.get('X-Studio-User')
      if (
        expectedUser &&
        state?.user &&
        expectedUser !== String(state.user.id)
      ) {
        return res
          .status(409)
          .json({ message: '账号已更换，请刷新页面后重新选择歌单' })
      }
      if (method === 'logout') {
        clearSession()
        return res.json({})
      }
      if (method === 'qr') {
        const cookie = {}
        const keyData = await call(api, 'login_qr_key', cookie)
        const key = verified(keyData.data?.unikey, '未能获取二维码，请重试')
        const qr = await call(api, 'login_qr_create', cookie, {
          key,
          qrimg: true,
        })
        const image = verified(qr.data?.qrimg)
        setSession({ cookie, key }, 10 * 60 * 1000)
        return res.json({ image })
      }
      if (method === 'check') {
        if (!state?.key) return res.json({ code: 800 })
        const { key, cookie } = state
        const { code } = await call(api, 'login_qr_check', cookie, { key })
        if (code === 800) clearSession()
        if (code !== 803) return res.json({ code })
        verified(cookie.MUSIC_U, '未能获取登录凭证，请重新扫码')
        const { data } = await call(api, 'login_status', cookie)
        const profile = data?.profile
        verified(isId(profile?.userId), '登录信息无效，请重新扫码')
        if (sessions.get(sid) !== state) return res.json({ code: 800 })
        const user = {
          id: profile.userId,
          name: profile.nickname,
          avatar: imageUrl(profile.avatarUrl),
        }
        setSession({ user, cookie, created: new Set() }, 12 * 60 * 60 * 1000)
        return res.json({ code, user })
      }
      if (!state?.user) throw new StudioError(401, '请先扫码登录')
      const request = (name, params) => call(api, name, state.cookie, params)
      const { id, ids, name, privacy } = req.body
      switch (method) {
        case 'playlists':
          return res.json(await readPlaylists(request, state.user.id))
        case 'tracks':
          return res.json(await readTracks(request, state, req.body))
        case 'album': {
          requireInput(isId(id))
          const { songs, album } = await request('album', { id })
          verified(Array.isArray(songs))
          return res.json({
            songs: songs.map((song) => songInfo(song, album)),
            album: albumInfo(album),
          })
        }
        case 'create': {
          requireInput(
            typeof name === 'string' &&
              name.trim() &&
              [...name.trim()].length <= 40,
            '请输入 1 至 40 个字符的歌单名',
          )
          requireInput([0, 10].includes(privacy))
          const result = await request('playlist_create', {
            name: name.trim(),
            privacy,
          })
          const created = result.id || result.playlist?.id
          verified(
            isId(created),
            '未获取到新歌单编号，请在网易云中检查创建结果',
          )
          state.created.add(Number(created))
          return res.json({ id: created })
        }
        case 'add': {
          requireInput(isId(id))
          if (!state.created.has(Number(id))) {
            throw new StudioError(403, '只能写入本次登录后新建的歌单')
          }
          requireInput(
            Array.isArray(ids) &&
              ids.length > 0 &&
              ids.length <= 100 &&
              ids.every(isId),
          )
          await request('playlist_tracks', {
            op: 'add',
            pid: id,
            tracks: ids.join(','),
          })
          return res.json({})
        }
        default:
          throw new StudioError(404, '未找到接口')
      }
    } catch (error) {
      if (error.status === 401) clearSession()
      next(error)
    }
  })
  app.use((error, req, res, next) => {
    if (error instanceof StudioError) {
      return res.status(error.status).json({ message: error.message })
    }
    if (
      error.type === 'entity.parse.failed' ||
      error.type === 'entity.too.large'
    ) {
      return res.status(400).json({ message: '请求格式不正确' })
    }
    res.status(500).json({ message: '处理请求失败，请重试' })
  })
  return app
}

if (require.main === module) {
  const port = Number(process.env.STUDIO_PORT || 3789)
  const url = `http://127.0.0.1:${port}/`
  const app = createApp(require('./api'))
  async function openPage() {
    if (!process.argv.includes('--open')) return
    try {
      const { default: open } = await import('open')
      await open(url)
    } catch {
      console.log('请复制上方地址，在浏览器中打开。')
    }
  }
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(
      `歌单扩展已启动  ${url}\n请保持此窗口开启，按 Ctrl+C 停止服务。`,
    )
    openPage()
  })
  server.on('error', async (error) => {
    // Double-clicking the launcher again should reopen our existing instance.
    if (error.code === 'EADDRINUSE') {
      try {
        const page = await fetch(url, {
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        })
        if (page.ok && (await page.text()).includes('src="studio.mjs"')) {
          console.log(`歌单扩展已在运行  ${url}`)
          return openPage()
        }
      } catch {
        // A different service is listening on this port.
      }
    }
    console.error(
      error.code === 'EADDRINUSE'
        ? `端口 ${port} 已被占用，请检查是否已启动。`
        : '服务启动失败。',
    )
    process.exitCode = 1
  })
}

module.exports = { createApp }
