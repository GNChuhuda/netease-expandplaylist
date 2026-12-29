import { validId, verified } from './checks.mjs'

// These are work limits, not a claim about the size of a user's history.
const recentLimit = 100
const rankLimit = 1000
const likesLimit = 20000
const pageSize = 100
const maxPages = 10

function add(set, id) {
  if (!validId(id)) return false
  set.add(Number(id))
  return true
}

// Never return the upstream order (e.g. most recently played or most popular).
const sorted = set => [...set].sort((a, b) => a - b)
const more = data => data?.hasMore ?? data?.more
const total = data => [data?.count, data?.total].find(n => Number.isSafeInteger(n) && n >= 0)

async function listening(get, uid, songs, artists) {
  let partial = false
  // Query recent plays and both rankings in order to retain session updates.
  // A missing feed is recoverable. A rejected session or rate limit is not.
  for (const [field, type] of [['list'], ['allData', 0], ['weekData', 1]]) {
    const recent = field === 'list'
    let data
    try {
      data = recent
        ? (await get('record_recent_song', { limit: recentLimit })).data
        : await get('user_record', { uid, type })
    } catch (error) {
      if ([401, 409, 429].includes(error?.status)) throw error
      partial = true
      continue
    }
    const rows = data?.[field]
    if (!Array.isArray(rows)) {
      partial = true
      continue
    }
    const cap = recent ? recentLimit : rankLimit
    if (rows.length > cap || more(data) || total(data) > rows.length) partial = true
    for (const row of rows.slice(0, cap)) {
      const track = recent ? row?.data : row?.song
      const id = recent && !validId(track?.id) ? row?.resourceId : track?.id
      if (!add(songs, id)) {
        partial = true
        continue
      }
      const credits = Array.isArray(track?.ar) && track.ar.length ? track.ar : track?.artists
      if (!Array.isArray(credits) || !credits.length) {
        partial = true
        continue
      }
      if (credits.length > 20) partial = true
      for (const artist of credits.slice(0, 20)) {
        if (!add(artists, artist?.id)) partial = true
      }
    }
  }
  verified(songs.size || !partial, '无法读取听歌记录，请稍后重试')
  return partial
}

async function likes(get, uid, songs) {
  const data = await get('likelist', { uid })
  verified(Array.isArray(data.ids), '无法读取红心歌曲，请稍后重试')
  let partial = data.ids.length > likesLimit || !!more(data) || total(data) > data.ids.length
  for (const id of data.ids.slice(0, likesLimit)) {
    if (!add(songs, id)) partial = true
  }
  verified(songs.size || !partial, '无法读取红心歌曲，请稍后重试')
  return partial
}

async function albums(get, ids) {
  const message = '无法读取收藏专辑，请稍后重试'
  let offset = 0
  let expected
  let partial = false
  const deadline = Date.now() + 15000
  for (let page = 0; page < maxPages; page++) {
    const data = await get('album_sublist', { limit: pageSize, offset })
    verified(Array.isArray(data.data), message)
    const rows = data.data
    const previous = ids.size
    for (const album of rows.slice(0, pageSize)) {
      if (!add(ids, album?.id)) partial = true
    }
    expected = total(data) ?? expected
    offset += rows.length
    if (rows.length > pageSize) partial = true
    const hasMore = more(data) ?? (expected != null ? offset < expected : rows.length === pageSize)
    if (!hasMore) {
      if (expected > ids.size) partial = true
      verified(ids.size || !partial, message)
      return partial
    }
    // Stop if a server silently ignores pagination or returns a repeated page.
    verified(ids.size, message)
    if (previous === ids.size || rows.length > pageSize || Date.now() >= deadline) break
  }
  return true
}

// One selected scope per request. Do not store the result in the session.
export async function exclusions(get, uid, scope) {
  const songIds = new Set()
  const artistIds = new Set()
  const albumIds = new Set()
  let partial
  if (scope === 'listening') partial = await listening(get, uid, songIds, artistIds)
  else if (scope === 'likes') partial = await likes(get, uid, songIds)
  else if (scope === 'albums') partial = await albums(get, albumIds)
  else throw new Error('Invalid exclusion scope')
  return { songIds: sorted(songIds), artistIds: sorted(artistIds), albumIds: sorted(albumIds), partial }
}
