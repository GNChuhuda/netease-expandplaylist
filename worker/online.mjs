// Anonymous visitors can start a QR flow. Only a completed NetEase login
// authorizes playlist operations. The frontend keeps an encrypted session
// envelope in tab memory and sends it explicitly; no browser cookies are used.
import { allowRequest } from './traffic.mjs'
import { Failure, check, validId, verified } from './checks.mjs'
import { exclusions } from './exclusions.mjs'
import { appendable, transfer } from './append.mjs'
import albumInfo from './album.cjs'

export const pagesOrigin = 'https://gnchuhuda.github.io'

const encoder = new TextEncoder()
const expired = '会话已失效，请重新扫码'
const ttl = 900
const random = (n) => crypto.getRandomValues(new Uint8Array(n))

function answer(data, status = 200, envelope) {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store, max-age=0',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex, nofollow',
  })
  if (envelope) headers.set('X-Studio-Session', envelope)
  return new Response(JSON.stringify(data), { status, headers })
}

// Only call with a verified NetEase profile or a still-valid sealed session.
// Both QR routes serve the same frontend. Its local drafts must survive a new
// tab, a different route, and rotation of the independent session secret.
async function signedInProfile(user, env) {
  const secret = env.DRAFT_KEY
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/i.test(secret) ||
      secret.toLowerCase() === env.SESSION_KEY.toLowerCase() || !validId(user.id))
    return { user }
  const key = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(secret.match(/../g), s => parseInt(s, 16)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const context = JSON.stringify(['shiyin-local-draft-v1', pagesOrigin, Number(user.id)])
  const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(context))
  const draftKey = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')
  return { user, draftKey }
}

async function sessionTools(secret, tab, origin) {
  check(
    typeof secret === 'string' && /^[0-9a-f]{64}$/i.test(secret),
    503,
    '服务未就绪，暂不能登录',
  )
  const key = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(secret.match(/../g), (s) => parseInt(s, 16)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  )
  const params = (iv) => ({
    name: 'AES-GCM',
    iv,
    additionalData: encoder.encode(
      JSON.stringify(['shiyin-worker-v1', pagesOrigin, origin, tab]),
    ),
  })
  return {
    async read(encoded) {
      try {
        if (!encoded || !/^[\w-]{36,3900}$/.test(encoded)) return null
        const bytes = Uint8Array.from(
          atob(encoded.replace(/-/g, '+').replace(/_/g, '/')),
          (s) => s.charCodeAt(0),
        )
        const data = await crypto.subtle.decrypt(
          params(bytes.slice(0, 12)),
          key,
          bytes.slice(12),
        )
        const state = JSON.parse(new TextDecoder().decode(data))
        return state.exp > Date.now() && state.end > Date.now() ? state : null
      } catch {
        return null
      }
    },
    async reply(data, state) {
      const remaining = Math.min(
        ttl,
        Math.floor((state.end - Date.now()) / 1000),
      )
      check(remaining > 0, 401, expired)
      state.exp = Date.now() + remaining * 1000
      const iv = random(12)
      const bytes = await crypto.subtle.encrypt(
        params(iv),
        key,
        encoder.encode(JSON.stringify(state)),
      )
      verified(bytes.byteLength < 2830, '登录信息过长，请重新扫码')
      const sealed = btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
      return answer(data, 200, sealed)
    },
  }
}

// Only a minimal, separate NetEase cookie jar goes upstream. No app headers,
// owner identifiers, end-user IPs or browser cookies are forwarded by the app.
function merge(jar, lines) {
  for (const line of lines || []) {
    const match = /^(MUSIC_U|__csrf|MUSIC_A)=([^;]*)/i.exec(line)
    if (!match) continue
    if (!match[2]) delete jar[match[1]]
    else jar[match[1]] = decodeURIComponent(match[2])
  }
}

async function call(api, name, jar, input = {}) {
  const res = await api[name]({ ...input, cookie: { ...jar } })
  const data = res?.body?.body || res?.body
  const code = Number(data?.code ?? data?.data?.code ?? res?.status)
  if ([429, 509].includes(code) || [429, 509].includes(res?.status))
    throw new Failure(429, '请求过于频繁，请稍后再试')
  // A catalog endpoint can decline anonymous access. Never use the user's
  // credentials to retry or treat this as expiration of their own session.
  if (jar === null && [301, 401, 403, 404].includes(code))
    throw new Failure(404, '该推荐来源暂不可用')
  if ([301, 401].includes(code) || (jar && res?.status === 401)) throw new Failure(401, expired)
  if (name === 'album' && code === 404) throw new Failure(404, '专辑不可用')
  if (name === 'login_qr_check') {
    verified(
      [800, 801, 802, 803].includes(code),
      '查询扫码状态失败，请刷新二维码',
    )
  } else {
    verified(
      res?.status === 200 &&
        data &&
        code === 200 &&
        (name !== 'playlist_tracks' || Number(data.code) === 200),
      {
        400: '网易云未接受此次操作，请检查输入',
        403: '网易云拒绝了访问，请检查账号和歌单权限',
        512: '歌曲未全部写入，请检查新歌单',
      }[code] || '网易云请求未成功，请稍后再试',
    )
  }
  if (jar !== null) merge(jar, res.cookie)
  return data
}

function cover(value) {
  if (typeof value !== 'string' || value.length > 1024) return ''
  try {
    const url = new URL(value)
    if (
      url.hostname.endsWith('.music.126.net') &&
      ['http:', 'https:'].includes(url.protocol)
    )
      return 'https://' + url.hostname + url.pathname
  } catch {}
  return ''
}

function label(text, max = 256) {
  return typeof text === 'string' ? text.trim().slice(0, max) : ''
}

// NetEase returns millisecond timestamps. Read the calendar year in UTC+8.
// Ignore the years bordering the Unix epoch: zero, -1 and second-based
// timestamps can all look like 1969/1970 releases. Keep earlier recordings.
function yearOfRelease(song, album) {
  const now = Date.now()
  for (const item of [song, song.al, song.album, album]) {
    const time = item?.publishTime
    if (!Number.isSafeInteger(time) || time > now) continue
    const year = new Date(time + 8 * 3600000).getUTCFullYear()
    if (year >= 1900 && (year < 1969 || year > 1970)) return year
  }
}

function song(s, album) {
  const a = s.al || s.album || album
  const releaseYear = yearOfRelease(s, album)
  const popularity = [s.pop, s.popularity].find(n => Number.isFinite(n) && n >= 0 && n <= 100)
  const credits = Array.isArray(s.ar) && s.ar.length ? s.ar : s.artists
  const names = []
  const artists = []
  for (const item of Array.isArray(credits) ? credits.slice(0, 20) : []) {
    const name = label(item?.name, 120)
    if (!name) continue
    names.push(name)
    if (validId(item.id)) artists.push({ id: Number(item.id), name })
  }
  return {
    id: Number(s.id),
    name: label(s.name) || '未知歌曲',
    artist: names.join(' / '),
    artists,
    // A single valid artist must not hide missing or truncated collaborators.
    ...(!artists.length || artists.length !== credits.length ? { creditsIncomplete: true } : {}),
    albumId: validId(a?.id) ? Number(a.id) : null,
    album: label(a?.name),
    cover: cover(a?.picUrl || album?.picUrl),
    ...(releaseYear !== undefined ? { releaseYear } : {}),
    ...(popularity !== undefined ? { popularity } : {}),
  }
}

const sources = new Map([
  ['similar', { name: 'simi_song', key: 'songs', max: 40 }],
  ['related', { name: 'simi_playlist', key: 'playlists', max: 10 }],
  ['popular', { name: 'artist_top_song', key: 'songs', max: 50 }],
])

async function recommendations(get, method, id) {
  const { name, key, max } = sources.get(method)
  let data
  try {
    data = await get(name, { id: Number(id), limit: max })
  } catch (error) {
    if (error instanceof Failure && error.status === 404) return { [key]: [] }
    throw error
  }
  const items = data[key]
  if (items === null) return { [key]: [] }
  verified(Array.isArray(items))
  const results = new Map()
  for (const item of items) {
    if (!validId(item?.id)) continue
    const candidateId = Number(item.id)
    if (results.has(candidateId)) continue
    if (key === 'playlists') {
      // Some lists omit privacy. Return references only. Reading the tracks
      // requires a fresh anonymous lookup with explicit public visibility.
      if (item.private || (item.privacy != null && ![0, '0'].includes(item.privacy))) continue
      results.set(candidateId, { id: candidateId })
    } else {
      if (!label(item.name) || (method === 'similar' && candidateId === Number(id))) continue
      results.set(candidateId, song(item))
    }
    if (results.size === max) break
  }
  return { [key]: [...results.values()] }
}

async function playlists(get, uid) {
  let offset = 0
  const lists = new Map()
  while (true) {
    const data = await get('user_playlist', { uid, offset, limit: 100 })
    verified(Array.isArray(data.playlist))
    const previous = lists.size
    for (const p of data.playlist)
      if (validId(p?.id))
        lists.set(p.id, {
          id: p.id,
          name: p.name,
          cover: cover(p.coverImgUrl),
          count: p.trackCount || 0,
          private: Number(p.privacy) === 10,
          owned: Number(p.userId ?? p.creator?.userId) === Number(uid),
          appendable: appendable(p, uid),
        })
    if (!data.more) return { playlists: [...lists.values()] }
    verified(lists.size > previous, '歌单列表已变化，请刷新重试')
    offset += data.playlist.length
  }
}

// Never forward arbitrary playlist text, language, mood or activity tags.
const musicStyles = new Set([
  '流行', '摇滚', '民谣', '电子', '舞曲', '说唱', '嘻哈', '轻音乐', '爵士', '乡村',
  'R&B/Soul', 'R&B', '古典', '民族', '金属', '朋克', '蓝调', '雷鬼', '世界音乐',
  '拉丁', 'New Age', '古风', '后摇', 'Bossa Nova', '另类/独立', '独立',
])

async function tracks(get, { id, offset = 0, limit = 500, publicOnly = false }) {
  check(
    validId(id) &&
      typeof publicOnly === 'boolean' &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      Number.isInteger(limit) &&
      limit > 0 &&
      limit <= 500,
  )
  const { playlist } = await get('playlist_detail', { id })
  const styles = new Set()
  if (publicOnly) {
    check(
      [0, '0'].includes(playlist?.privacy) && !playlist.private,
      404,
      '此推荐歌单不公开或不可用',
    )
    if (Array.isArray(playlist.tags)) {
      for (const tag of playlist.tags) if (musicStyles.has(tag)) styles.add(tag)
    }
  }
  verified(Array.isArray(playlist?.trackIds))
  const total = playlist.trackIds.length
  const nextOffset = Math.min(total, offset + limit)
  const ids = playlist.trackIds
    .slice(offset, nextOffset)
    .map((x) => x?.id)
    .filter(validId)
  const page = { total, nextOffset }
  if (styles.size) page.styleTags = [...styles]
  if (!ids.length) return { songs: [], unavailableIds: [], ...page }
  const data = await get('song_detail', { ids: ids.join(',') })
  verified(Array.isArray(data.songs))
  const map = new Map(data.songs.filter((s) => validId(s?.id)).map((s) => [Number(s.id), s]))
  return {
    songs: ids
      .map((i) => map.get(Number(i)))
      .filter(Boolean)
      .map((s) => song(s)),
    unavailableIds: ids.map(Number).filter((id) => !map.has(id)),
    ...page,
  }
}

async function readInput(req) {
  const size = 16384
  check(req.body && Number(req.headers.get('content-length') || 0) < size, 413)
  const bytes = new Uint8Array(size)
  const reader = req.body.getReader()
  let used = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (used + value.length >= size) {
        reader.cancel().catch(() => {})
        throw new Failure(413, '请求内容过长')
      }
      bytes.set(value, used)
      used += value.length
    }
  } finally {
    reader.releaseLock()
  }
  let input
  try {
    input = JSON.parse(new TextDecoder().decode(bytes.subarray(0, used)))
  } catch {
    throw new Failure(400, '请求格式不正确')
  }
  check(input && typeof input === 'object' && !Array.isArray(input))
  return input
}

export async function handleApi(req, env, api) {
  try {
    const url = new URL(req.url)
    const h = req.headers
    const tab = h.get('x-studio-tab')
    check(
      req.method === 'POST' &&
        h.get('origin') === pagesOrigin &&
        !url.search &&
        /^application\/json(?:;|$)/i.test(h.get('content-type')) &&
        /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(tab),
      403,
      '请从本站重新打开页面',
    )
    const method = url.pathname.slice(5)
    const input = await readInput(req)
    if (method === 'logout') return answer({}, 200, 'clear')
    if (method === 'qr' || method === 'check') {
      check(
        await allowRequest(method, h, tab),
        429,
        '请求过于频繁，请稍等一分钟再试',
      )
    }
    const tools = await sessionTools(env.SESSION_KEY, tab, url.origin)
    const state = await tools.read(h.get('x-studio-session'))
    if (method === 'session')
      return state?.user && state.cookie?.MUSIC_U
        ? await tools.reply(await signedInProfile(state.user, env), state)
        : answer({ user: null }, 200, state?.key ? undefined : 'clear')
    if (method === 'qr') {
      const cookie = {
        deviceId: Array.from(random(26), (x) =>
          x.toString(16).padStart(2, '0'),
        ).join(''),
      }
      const key = verified(
        (await call(api, 'login_qr_key', cookie)).data?.unikey,
        '网易云未能生成登录码，请稍后再试',
      )
      const qr = await call(api, 'login_qr_create', cookie, {
        key,
        qrimg: true,
      })
      const image = verified(qr.data?.qrimg)
      return await tools.reply(
        { image },
        { cookie, key, end: Date.now() + 3 * 60000 },
      )
    }
    if (method === 'check') {
      if (!state?.key) return answer({ code: 800 }, 200, 'clear')
      const { key, cookie } = state
      const code = Number(
        (await call(api, 'login_qr_check', cookie, { key })).code,
      )
      if (code === 800) return answer({ code }, 200, 'clear')
      if (code !== 803) return await tools.reply({ code }, state)
      verified(cookie.MUSIC_U, '登录未完成，请重新扫码')
      delete cookie.MUSIC_A
      const { data } = await call(api, 'login_status', cookie)
      const profile = data?.profile
      verified(validId(profile?.userId), '无法获取登录信息，请重新扫码')
      const user = {
        id: profile.userId,
        name: String(profile.nickname || '网易云用户').slice(0, 80),
        avatar: cover(profile.avatarUrl),
      }
      return await tools.reply(
        { code, ...await signedInProfile(user, env) },
        { user, cookie, end: Date.now() + 7200000 },
      )
    }
    check(state?.user && state.cookie.MUSIC_U, 401, expired)
    check(
      h.get('x-studio-user') === String(state.user.id),
      409,
      '账号已切换，请重新扫码',
    )
    const { id, ids, name, privacy } = input
    const discover = sources.has(method)
    if (discover || (method === 'tracks' && input.publicOnly === true)) {
      check(validId(id))
      check(
        await allowRequest('discovery', h, tab),
        429,
        '获取推荐过于频繁，请稍等一分钟再试',
      )
      const getPublic = (key, params) => call(api, key, null, params)
      const result = discover
        ? await recommendations(getPublic, method, id)
        : await tracks(getPublic, input)
      return await tools.reply(result, state)
    }
    const get = (key, params) => call(api, key, state.cookie, params)
    let result
    switch (method) {
      case 'exclusions':
        check(
          Object.keys(input).length === 1 &&
            ['listening', 'likes', 'albums'].includes(input.scope),
        )
        check(
          await allowRequest('exclusions', h, tab),
          429,
          '读取排除项过于频繁，请稍等一分钟再试',
        )
        result = await exclusions(get, state.user.id, input.scope)
        break
      case 'playlists':
        result = await playlists(get, state.user.id)
        break
      case 'tracks':
        result = await tracks(get, input)
        break
      case 'album': {
        check(validId(id))
        const { album, songs } = await get('album', { id })
        verified(Array.isArray(songs))
        result = { songs: songs.map((s) => song(s, album)), album: albumInfo(album) }
        break
      }
      case 'inspect':
      case 'append': {
        // Use the same authenticated cookie for identity, ownership and the
        // write. A Set-Cookie on a read cannot switch accounts mid-operation.
        const pinned = (key, params) => {
          check(state.exp > Date.now() && state.end > Date.now(), 401, expired)
          if (key === 'playlist_tracks') check(!req.signal?.aborted)
          return call(api, key, { ...state.cookie }, params)
        }
        result = await transfer(method, input, pinned, state.user.id, state.appendTarget)
        // The sealed tab session holds only the checked ID and visibility.
        // Never grant the legacy add route permission for an existing list.
        if (method === 'inspect') state.appendTarget = { id: result.id, private: result.private }
        break
      }
      case 'create': {
        check(
          typeof name === 'string' &&
            name.trim().length &&
            [...name.trim()].length <= 40 &&
            [0, 10].includes(privacy),
        )
        const created = await get('playlist_create', {
          name: name.trim(),
          privacy,
        })
        const target = created.id || created.playlist?.id
        verified(
          validId(target),
          '未收到歌单编号，请先检查网易云音乐，避免重复创建',
        )
        state.target = Number(target)
        delete state.appendTarget
        result = { id: target }
        break
      }
      case 'add':
        check(
          validId(id) && Number(id) === state.target,
          403,
          '只能向当前会话刚创建的歌单添加曲目',
        )
        check(
          Array.isArray(ids) &&
            ids.length > 0 &&
            ids.length <= 100 &&
            ids.every(validId),
        )
        await get('playlist_tracks', {
          op: 'add',
          pid: id,
          tracks: ids.join(','),
        })
        result = {}
        break
      default:
        throw new Failure(404, '找不到所需功能')
    }
    return await tools.reply(result, state)
  } catch (error) {
    // Avoid logging rejected upstream responses, headers, user data or credentials.
    if (error instanceof Failure)
      return answer(
        { message: error.message },
        error.status,
        [401, 409].includes(error.status) ? 'clear' : undefined,
      )
    return answer({ message: '暂时无法连接网易云音乐，请稍后再试。' }, 502)
  }
}
