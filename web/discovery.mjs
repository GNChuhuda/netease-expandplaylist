import { readOriginals, throwIfAborted, wait } from './expand.mjs'
import { chooseSeeds, isExcluded, rankRecommendations } from './recommend.mjs'
import { evaluateCase, splitAlbums } from './evaluation.mjs'

const valid = id => Number.isSafeInteger(Number(id)) && Number(id) > 0
const artistIds = song => (song.artists || []).map(a => Number(a.id)).filter(valid)

// Preserve the parent cancellation even during slow metadata reads. An
// individual timeout must never leave the picker spinning for the whole session.
function timed(api) {
  return async (method, body, signal) => {
    throwIfAborted(signal)
    const local = new AbortController()
    const cancel = () => local.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(cancel, 18000)
    try {
      return await api(method, body, local.signal)
    } catch (error) {
      throwIfAborted(signal)
      if (local.signal.aborted) throw new Error('读取歌曲超时，请稍后再试。')
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }
}

export async function collectEvidence({
  originals, sourceId, api, signal, onProgress = () => {}, delay = 220,
}) {
  const seeds = chooseSeeds(originals, 12)
  const evidence = []
  const known = new Set(originals.flatMap(artistIds))
  const artists = new Map()
  const related = new Map()
  let attempts = 0
  let failed = 0
  const errorsByMethod = new Map()
  const retriever = timed(api)
  const total = seeds.length + 11
  async function get(method, details, field, label) {
    throwIfAborted(signal)
    if (errorsByMethod.get(method) >= 3) return []
    if (attempts) await wait(delay, signal)
    onProgress({ stage: 'candidates', label, done: attempts++, total })
    try {
      const result = await retriever(method, details, signal)
      throwIfAborted(signal)
      if (!Array.isArray(result?.[field])) throw new Error('推荐来源返回的数据不完整')
      return result[field].filter(s => valid(s?.id))
    } catch (error) {
      throwIfAborted(signal)
      if ([401, 409, 403].includes(error.status)) throw error
      if (error.status === 429 || error.kind === 'network' || error.name === 'AbortError')
        throw error
      failed++
      errorsByMethod.set(method, (errorsByMethod.get(method) || 0) + 1)
      return []
    }
  }
  function add(kind, seedId, sourceId, songs) {
    if (songs.length) evidence.push({ kind, seedId: Number(seedId), sourceId, songs })
  }
  // At most 23 serial lookups per run. No audio, lyrics or unbounded album scans.
  for (const seed of seeds) {
    const id = Number(seed.id)
    const songs = await get('similar', { id }, 'songs', '寻找相似歌曲')
    add('similar', id, id, songs)
    for (const song of songs) {
      for (const artist of artistIds(song)) {
        if (known.has(artist)) continue
        if (!artists.has(artist)) artists.set(artist, new Set())
        artists.get(artist).add(id)
      }
    }
  }
  for (const seed of seeds.slice(0, 3)) {
    const lists = await get('related', { id: Number(seed.id) }, 'playlists', '寻找相关公开歌单')
    for (const list of lists) {
      const id = Number(list.id)
      if (id === Number(sourceId)) continue
      if (!related.has(id)) related.set(id, new Set())
      related.get(id).add(Number(seed.id))
    }
  }
  // One contribution per actual source; keep links to its different seeds.
  const strongest = map => [...map].sort((a, b) => b[1].size - a[1].size).slice(0, 3)
  for (const [id, ids] of strongest(related)) {
    const songs = await get('tracks', { id, limit: 40, offset: 0, publicOnly: true },
      'songs', '从公开歌单中寻找交集')
    for (const seedId of ids) add('related', seedId, id, songs)
  }
  for (const [id, ids] of strongest(artists)) {
    const songs = await get('popular', { id }, 'songs', '探索相似歌曲的歌手')
    for (const seedId of ids) add('artist', seedId, id, songs)
  }
  const familiar = new Set()
  for (const seed of seeds) {
    const id = artistIds(seed)[0]
    if (!id || familiar.has(id)) continue
    familiar.add(id)
    const songs = await get('popular', { id }, 'songs', '寻找熟悉歌手的其他作品')
    add('popular', seed.id, id, songs)
    if (familiar.size === 2) break
  }
  throwIfAborted(signal)
  if (!evidence.length && failed) throw new Error('推荐来源暂时不可用，请稍后再试。')
  return { evidence, seedCount: seeds.length, failed }
}

export async function discover(options) {
  const { originals, unavailableCount, unavailableIds } =
    await readOriginals({ ...options, api: timed(options.api) })
  const result = await collectEvidence({ ...options, originals, sourceId: options.source.id })
  return { originals, unavailableIds, unavailableCount, ...result }
}

// Fetch a separate pool using ONLY the training split. Never pass the full
// playlist's candidate lists, artist choices or album filters to the experiment.
export async function assessDiscovery({ data, source, ...options }) {
  const { train } = splitAlbums(data.originals, data.unavailableIds)
  const { evidence, failed } = await collectEvidence({ ...options, originals: train, sourceId: source.id })
  const summary = evaluateCase({
    id: source.id, originals: data.originals, unavailableIds: data.unavailableIds, evidence,
  }, 30)
  return { ...summary, failed }
}

export function createDiscovery(data) {
  const picked = new Map()
  const seen = new Set()
  const options = { exploration: 50, excludeAlbums: true, onlyNewArtists: false, limit: 30 }
  let batch = []
  let exclusions
  function refresh(reset = false) {
    if (reset) seen.clear()
    batch = rankRecommendations({ ...data, ...options, exclusions, seenIds: [...seen] })
    return batch
  }
  refresh()
  return {
    options, data, picked, includeOriginals: false, filtering: false,
    setExclusions(next) {
      const previous = picked.size
      exclusions = next
      if (next && picked.size) {
        // The same ID can arrive with more complete credits from a second
        // source. Recheck every version, just as the ranker does.
        for (const { songs } of data.evidence) {
          for (const song of songs) {
            const id = Number(song.id)
            if (picked.has(id) && isExcluded(song, next)) picked.delete(id)
          }
        }
      }
      refresh(true)
      return previous - picked.size
    },
    get size() { return picked.size },
    get batch() { return batch },
    get hasPrevious() { return seen.size > 0 },
    refresh,
    next() {
      const previous = batch
      for (const song of previous) seen.add(Number(song.id))
      if (refresh().length) return true
      for (const song of previous) seen.delete(Number(song.id))
      batch = previous
      return false
    },
    toggle(song, checked) {
      if (checked && (!exclusions || !isExcluded(song, exclusions))) picked.set(Number(song.id), song)
      else picked.delete(Number(song.id))
    },
    selectedResult() {
      const originals = this.includeOriginals ? data.originals : []
      const songs = [...originals, ...picked.values()]
      const albums = new Map(songs.filter(s => valid(s.albumId)).map(s => [Number(s.albumId),
        { id: s.albumId, name: s.album, artist: s.artist, cover: s.cover }]))
      return {
        songs, albums: [...albums.values()], originalCount: originals.length,
        addedCount: picked.size, missingCount: 0, unavailableAlbums: 0,
        unavailableCount: this.includeOriginals ? data.unavailableCount : 0,
      }
    },
  }
}
