const MAX_TRACKS = 50000
const MAX_PLAYLISTS = 500
const MAX_REFERENCES = 100000
const albumFields = [
  ['albumType', 'type', '专辑类型'],
  ['albumSubType', 'subType', '专辑子类型'],
  ['albumArtist', 'artist', '专辑歌手'],
]

function checkId(id, label) {
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error(`${label} ID 必须是正整数，且不能超过安全整数范围。`)
  }
  return id
}

function text(value, label, optional = false) {
  if (optional && value == null) return ''
  if (typeof value !== 'string' || (!optional && !value.trim())) {
    throw new Error(`请检查${label}，这里需要填写文字。`)
  }
  if (value.length > 512) throw new Error(`${label}不能超过 512 个字符。`)
  if (
    /:\/\/|(?:^|\s)\/\/\S|\b(?:data:|javascript:|mailto:|www\.)\S/i.test(value)
  ) {
    throw new Error(`${label}中不能包含链接。`)
  }
  return value.trim()
}

// Both directions use the same allowlist. Never copy arbitrary metadata or cover URLs.
function cleanTracks(rows, metadata) {
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error('请导入包含歌曲信息的曲库 JSON 文件，tracks 不能为空。')
  }
  if (rows.length > MAX_TRACKS) throw new Error('曲库最多支持 50000 首歌曲。')
  const ids = new Set()
  return rows.map((row, i) => {
    const id = checkId(row?.id, `第 ${i + 1} 首歌曲的`)
    if (ids.has(id)) throw new Error(`歌曲 ID ${id} 重复，请检查 tracks。`)
    ids.add(id)
    const albumId = row.albumId == null ? null : checkId(row.albumId, `歌曲 ${id} 的专辑`)
    const album = metadata?.get(albumId)
    const track = {
      id,
      name: text(row.name, `歌曲 ${id} 的名称`),
      artist: text(row.artist, `歌曲 ${id} 的歌手`, true),
      albumId,
      album: text(album?.name || row.album, `歌曲 ${id} 的专辑名`, true),
    }
    for (const [field, , label] of albumFields) {
      const value = text(album?.[field] || row[field], `歌曲 ${id} 的${label}`, true)
      if (track.albumId && value) track[field] = value
    }
    return track
  })
}

export function parseLibrary(data) {
  if (!Array.isArray(data?.playlists) || !data.playlists.length) {
    throw new Error(
      '请选择包含 tracks 和 playlists 的曲库 JSON 文件，至少需要一个歌单。',
    )
  }
  if (data.playlists.length > MAX_PLAYLISTS) {
    throw new Error('曲库最多支持 500 个歌单。')
  }
  const tracks = new Map()
  const albums = new Map()
  const lists = new Map()
  for (const row of cleanTracks(data.tracks)) {
    const song = Object.freeze({ ...row, cover: null })
    tracks.set(song.id, song)
    if (song.albumId === null) continue
    if (!albums.has(song.albumId)) albums.set(song.albumId, { songs: [], album: {} })
    const { songs, album } = albums.get(song.albumId)
    songs.push(song)
    album.name ||= song.album
    for (const [field, key] of albumFields) {
      if (song[field]) album[key] ||= song[field]
    }
  }

  let references = 0
  const playlists = data.playlists.map((row, i) => {
    const id = checkId(row?.id, `第 ${i + 1} 个歌单的`)
    if (lists.has(id)) throw new Error(`歌单 ID ${id} 重复，请检查 playlists。`)
    const name = text(row.name, `歌单 ${id} 的名称`)
    if (!Array.isArray(row.songIds) || !row.songIds.length) {
      throw new Error(`歌单 ${id} 的 songIds 不能为空。`)
    }
    references += row.songIds.length
    if (references > MAX_REFERENCES) {
      throw new Error('所有歌单合计最多可以引用 100000 首歌曲。')
    }
    const members = []
    const seen = new Set()
    for (const songId of row.songIds) {
      checkId(songId, `歌单 ${id} 的歌曲`)
      if (seen.has(songId))
        throw new Error(`歌单 ${id} 中歌曲 ID ${songId} 重复。`)
      if (!tracks.has(songId))
        throw new Error(`歌单 ${id} 引用的歌曲 ${songId} 在 tracks 中缺失。`)
      seen.add(songId)
      members.push(tracks.get(songId))
    }
    lists.set(id, members)
    return { id, name, count: members.length, cover: null, owned: true }
  })

  async function api(method, params = {}, signal) {
    signal?.throwIfAborted()
    const { id, offset = 0, limit = 500 } = params
    if (method === 'tracks') {
      const list = lists.get(id)
      if (!list) throw new Error('曲库中找不到该歌单。')
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(limit) ||
        limit <= 0
      ) {
        throw new Error('读取歌曲的分页参数无效。')
      }
      const songs = list.slice(offset, offset + limit)
      return { songs, total: list.length, nextOffset: offset + songs.length }
    }
    if (method === 'album') {
      checkId(id, '专辑')
      const entry = albums.get(id)
      if (!entry) return { songs: [] }
      return { songs: entry.songs.slice(), album: { ...entry.album } }
    }
    throw new Error('文件曲库为只读模式，仅支持读取歌单和专辑。')
  }
  return { playlists, api }
}

// Store the original selection separately so importing the file can reproduce the expansion.
export function makeLibrary(source, result, albumCache) {
  const id = checkId(source?.id, '歌单')
  const name = text(source.name, '歌单名称')
  const metadata = new Map(result?.albums?.map(album => [album.id, album]))
  const tracks = cleanTracks(result?.songs, metadata)
  const count = result.originalCount
  if (!Number.isSafeInteger(count) || count <= 0 || count > tracks.length) {
    throw new Error('原歌单曲目数无效，请重新分析。')
  }
  const songIds = tracks.slice(0, count).map((song) => song.id)
  // Include only candidates from albums skipped in this preview. They are in
  // the library for a later import, never in either playlist's selected IDs.
  if (albumCache && result.skippedAlbums?.length) {
    const seen = new Set(tracks.map(song => song.id))
    const extra = []
    for (const { id } of result.skippedAlbums) {
      for (const song of albumCache.get(id)?.songs || []) {
        if (song.albumId !== id || seen.has(song.id)) continue
        seen.add(song.id)
        if (seen.size > MAX_TRACKS) throw new Error('曲库最多支持 50000 首歌曲。')
        extra.push(song)
      }
    }
    if (extra.length) tracks.push(...cleanTracks(extra, metadata))
  }
  return { tracks, playlists: [{ id, name, songIds }] }
}
