import { albumCredit, classifyAlbum } from './album-types.mjs'
export { ALBUM_TYPES, classifyAlbum } from './album-types.mjs'

const PAGE_SIZE = 500
const BATCH_SIZE = 100

// Require a version marker on the track itself. A piano piece, an OST or an
// artist/album containing the word "伴奏" isn't evidence of a backing track.
const backingVersion = /(?:^|[\s([【「《·:~/_–—-])(?:original\s+)?(?:instrumental|inst\.?|karaoke|off[\s-]*vocals?|without\s+vocals?|backing\s+track|minus[\s-]*one|カラオケ|卡拉OK)(?:\s*(?:ver\.?|version|mix|track|版))?(?=\s*(?:$|[)\]】」》·:~/_–—(-]))/iu
const backingTag = /[(【\[][^()【】\[\]]{0,18}伴奏[^()【】\[\]]{0,15}[)】\]]/
const backingSuffix = /(?:伴奏(?:版|曲|带|帶|音乐|音樂|音源)?|伴唱版|卡拉OK版|カラオケ版)$/i
export function isBackingTrack(song) {
  if (typeof song?.name !== 'string') return false
  const name = song.name.normalize('NFKC').trim()
  if (backingVersion.test(name)) return true
  // “无伴奏” means a cappella or unaccompanied, the opposite of a backing track.
  const version = name.replace(/[无無]伴奏/g, '')
  return backingTag.test(version) ||
    (backingSuffix.test(version) && !/[为為给給][你我他她]伴奏$/.test(version))
}

function abortReason(signal) {
  return signal.reason ?? new DOMException('操作已取消', 'AbortError')
}

export function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal)
}

function validId(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value > 0
}

export function wait(ms, signal) {
  throwIfAborted(signal)
  if (ms <= 0) return
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() {
      clearTimeout(timer)
      reject(abortReason(signal))
    }
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

function checkSongs(songs) {
  if (!Array.isArray(songs) || songs.some((song) => !validId(song?.id))) {
    throw new Error('歌曲数据不完整，请稍后重试。')
  }
}

// Shared read-only pagination for album expansion and recommendations.
export async function readOriginals({
  source,
  api,
  onProgress = () => {},
  signal,
  delay = 300,
}) {
  const tracks = new Map()
  const unavailableIds = []
  let total = source.count
  let offset = 0
  let unavailableCount = 0
  function reading() {
    onProgress({ stage: 'tracks', done: offset, total, label: source.name })
  }

  throwIfAborted(signal)
  reading()
  do {
    if (offset) await wait(delay, signal)
    throwIfAborted(signal)
    const page = await api(
      'tracks',
      { id: source.id, offset, limit: PAGE_SIZE },
      signal,
    )
    throwIfAborted(signal)
    checkSongs(page?.songs)
    if (offset && page.total != null && page.total !== total) {
      throw new Error('原歌单的曲目数量已变化，请重新分析。')
    }
    total = page.total ?? total
    // An unavailable track can occupy a position without returning song details.
    const next = page.nextOffset ?? offset + page.songs.length
    if (
      !Number.isSafeInteger(next) ||
      next < offset + page.songs.length ||
      (next === offset && offset < total)
    ) {
      throw new Error('未能读取完整歌单，请刷新歌单后重试。')
    }
    unavailableCount += next - offset - page.songs.length
    if (Array.isArray(page.unavailableIds))
      unavailableIds.push(...page.unavailableIds.filter(validId).map(Number))
    for (const song of page.songs) tracks.set(Number(song.id), song)
    offset = next
    reading()
  } while (offset < total)

  if (!tracks.size) throw new Error('这个歌单没有可用歌曲，请换一个歌单。')
  return { originals: [...tracks.values()], unavailableCount, unavailableIds }
}

// The caller owns this map and drops it on a playlist/account change.
const originalKey = Symbol('originals')

export async function analyze({
  source, api, onProgress = () => {}, signal, delay = 300, albumTypes = [], albumCache,
}) {
  throwIfAborted(signal)
  const enabled = new Set(albumTypes)
  let original = albumCache?.get(originalKey)
  if (!original || original.source !== source) {
    albumCache?.clear()
    const data = await readOriginals({ source, api, onProgress, signal, delay })
    throwIfAborted(signal)
    original = { source, ...data }
    albumCache?.set(originalKey, original)
  }
  const { originals, unavailableCount } = original
  const tracks = new Map(originals.map(song => [Number(song.id), song]))
  const albumMap = new Map()
  const originalCount = tracks.size
  let missingCount = 0
  for (const song of tracks.values()) {
    if (!validId(song.albumId)) {
      missingCount++
      continue
    }
    const id = Number(song.albumId)
    if (!albumMap.has(id)) {
      albumMap.set(id, {
        id,
        name: song.album,
        cover: song.cover,
        artist: song.artist,
        ...(song.albumType && { albumType: song.albumType }),
        ...(song.albumSubType && { albumSubType: song.albumSubType }),
        ...(song.albumArtist && { albumArtist: song.albumArtist }),
      })
    }
  }

  const albums = [...albumMap.values()]
  const skippedAlbums = []
  const backingIds = new Set()
  let requested = false
  let unavailableAlbums = 0
  for (const [i, album] of albums.entries()) {
    const progress = {
      stage: 'albums',
      total: albums.length,
      label: album.name,
    }
    onProgress({ ...progress, done: i })
    throwIfAborted(signal)
    let response = albumCache?.get(album.id)
    if (!response) {
      if (requested) await wait(delay, signal)
      throwIfAborted(signal)
      requested = true
      try {
        response = await api('album', { id: album.id }, signal)
      } catch (error) {
        if (error.status !== 404) throw error
        response = { songs: [] }
      }
      throwIfAborted(signal)
      checkSongs(response?.songs)
      if (response.songs.length) albumCache?.set(album.id, response)
    }
    const { songs, album: info } = response
    if (!songs.length) {
      unavailableAlbums++
    } else {
      const credit = info && albumCredit(info)
      if (credit) album.albumArtist = credit
      if (info?.type) album.albumType = info.type
      if (info?.subType) album.albumSubType = info.subType
      album.name = info?.name || album.name || songs[0].album
      const types = classifyAlbum({
        name: album.name, type: album.albumType, subType: album.albumSubType, artist: album.albumArtist,
      })
      if (types.length && !types.some(key => enabled.has(key))) {
        skippedAlbums.push({ id: album.id, name: album.name || '未命名专辑', types })
      } else {
        for (const song of songs) {
          const id = Number(song.id)
          if (tracks.has(id) || backingIds.has(id)) continue
          if (isBackingTrack(song)) backingIds.add(id)
          else tracks.set(id, song)
        }
      }
    }
    onProgress({ ...progress, done: i + 1 })
  }
  throwIfAborted(signal)
  return {
    songs: [...tracks.values()],
    albums,
    originalCount,
    addedCount: tracks.size - originalCount,
    missingCount,
    unavailableCount,
    unavailableAlbums,
    skippedAlbums,
    skippedBackingCount: backingIds.size,
  }
}

// Only called after confirmation. Never retry a write automatically.
export async function publish({
  result,
  name,
  privacy = 10,
  api,
  onProgress = () => {},
  delay = 500,
}) {
  checkSongs(result?.songs)
  if (!result.songs.length) throw new Error('没有可以添加的歌曲。')
  if (!name?.trim()) throw new Error('请填写新歌单名称。')
  if (![0, 10].includes(privacy)) throw new Error('请选择歌单可见范围。')
  const ids = result.songs.map((song) => Number(song.id))
  const total = ids.length
  onProgress({ stage: 'create', done: 0, total })
  const created = await api('create', { name: name.trim(), privacy })
  if (!validId(created?.id)) {
    throw new Error('未收到新歌单 ID，请先在网易云音乐中检查是否已创建。')
  }
  const id = Number(created.id)
  let written = 0
  try {
    onProgress({ stage: 'add', done: written, total, id })
    while (written < total) {
      if (written) await wait(delay)
      const batch = ids.slice(written, written + BATCH_SIZE)
      await api('add', { id, ids: batch })
      written += batch.length
      onProgress({ stage: 'add', done: written, total, id })
    }
  } catch (cause) {
    const error = new Error(cause?.message || '写入歌曲失败，请检查新歌单。', {
      cause,
    })
    error.status = cause?.status
    error.newPlaylistId = id
    error.written = written
    throw error
  }
  return id
}
