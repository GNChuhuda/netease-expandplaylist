import { readOriginals, throwIfAborted, wait } from './expand.mjs'
import { chooseSeeds, rankBatch } from './recommend.mjs'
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
  originals, sourceId, api, signal, onProgress = () => {}, delay = 220, continuation,
}) {
  // Work on a copy so a cancelled or rate-limited refill can be retried.
  const plan = continuation ? structuredClone(continuation) : {
    sourceId: Number(sourceId), round: 0, similarCount: 0, relatedCount: 0,
    artists: new Map(), related: new Map(), pages: new Map(), queried: new Set(),
  }
  const { artists, related, pages, queried } = plan
  const maximum = continuation ? 10 : 23
  const seeds = chooseSeeds(originals, continuation ? plan.similarCount + 6 : 12)
  const fresh = seeds.slice(plan.similarCount)
  const search = seeds.slice(plan.relatedCount, plan.relatedCount + (continuation ? 1 : 3))
  const evidence = []
  const known = new Set(originals.flatMap(artistIds))
  let attempts = 0
  let failed = 0
  const errorsByMethod = new Map()
  const retriever = timed(api)
  const total = continuation ? maximum : seeds.length + 11
  async function get(method, details, field, label) {
    throwIfAborted(signal)
    if (errorsByMethod.get(method) >= 3) return []
    if (attempts) await wait(delay, signal)
    onProgress({ stage: 'candidates', label, done: attempts++, total })
    try {
      const result = await retriever(method, details, signal)
      throwIfAborted(signal)
      if (!Array.isArray(result?.[field])) throw new Error('推荐来源返回的数据不完整')
      if (method === 'tracks') {
        const next = result.nextOffset ?? details.offset + result.songs.length
        const total = result.total ?? (result.songs.length === details.limit ? next + 1 : next)
        if (Number.isSafeInteger(next) && next > details.offset && next <= details.offset + details.limit &&
            next < total && next < 200) pages.set(details.id, next)
      }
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
  function add(kind, seedId, sourceId, songs, offset = 0) {
    if (songs.length) evidence.push({ kind, seedId: Number(seedId), sourceId, songs, ...(offset ? { offset } : {}) })
  }
  // First pass stays identical for the evaluation. Subsequent passes can
  // look beyond the first twelve seeds, without re-reading the originals.
  for (const seed of fresh) {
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
  for (const seed of search) {
    const lists = await get('related', { id: Number(seed.id) }, 'playlists', '寻找相关公开歌单')
    for (const list of lists) {
      const id = Number(list.id)
      if (id === plan.sourceId) continue
      if (!related.has(id)) related.set(id, new Set())
      related.get(id).add(Number(seed.id))
    }
  }
  // One contribution per actual source; keep links to its different seeds.
  const strongest = map => [...map].sort((a, b) => b[1].size - a[1].size)
  // Read the next page of the first three lists before rotating through
  // other related playlists. A null offset marks an exhausted source.
  const pending = strongest(related).filter(([id]) => pages.get(id) !== null)
  const priority = id => pages.get(id) === 40 ? 0 : pages.has(id) ? 2 : 1
  pending.sort(([a], [b]) => priority(a) - priority(b))
  for (const [id, ids] of pending.slice(0, 3)) {
    const offset = pages.get(id) ?? 0
    pages.set(id, null)
    const limit = continuation ? Math.min(80, 200 - offset) : 40
    const songs = await get('tracks', { id, limit, offset, publicOnly: true },
      'songs', '从公开歌单中寻找交集')
    for (const seedId of ids) add('related', seedId, id, songs, offset)
  }
  const nextArtists = strongest(artists).filter(([id]) => !queried.has(id))
  for (const [id, ids] of nextArtists.slice(0, Math.min(3, maximum - attempts))) {
    queried.add(id)
    const songs = await get('popular', { id }, 'songs', '探索相似歌曲的歌手')
    for (const seedId of ids) add('artist', seedId, id, songs)
  }
  let familiarCount = 0
  for (const seed of continuation ? [] : seeds) {
    const id = artistIds(seed)[0]
    if (!id || queried.has(id)) continue
    queried.add(id)
    const songs = await get('popular', { id }, 'songs', '寻找熟悉歌手的其他作品')
    add('popular', seed.id, id, songs)
    if (++familiarCount === 2) break
  }
  throwIfAborted(signal)
  if (!evidence.length && failed) throw new Error('推荐来源暂时不可用，请稍后再试。')
  plan.similarCount = seeds.length
  plan.relatedCount += search.length
  if (continuation) plan.round++
  const more = plan.round < 8 && (
    (seeds.length < originals.length && fresh.length === (continuation ? 6 : 12)) ||
    plan.relatedCount < seeds.length ||
    [...related.keys()].some(id => pages.get(id) !== null) ||
    [...artists.keys()].some(id => !queried.has(id))
  )
  return { evidence, seedCount: seeds.length, failed, continuation: more ? plan : null }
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
  let seen = new Set()
  const displayed = new Set()
  const options = { exploration: 50, excludeAlbums: true, onlyNewArtists: false, limit: 30 }
  let batch = []
  let exclusions
  let allowed
  let loading = false
  let number = 1
  const rank = seenIds => rankBatch({ ...data, ...options, exclusions, seenIds })
  function apply(result) {
    allowed = result.allowed
    for (const id of picked.keys()) if (!allowed.has(id)) picked.delete(id)
    batch = result.songs
    return batch
  }
  function refresh(reset = false) {
    if (reset) {
      seen.clear()
      displayed.clear()
      number = 1
    }
    return apply(rank(seen))
  }
  function advance(previous, result) {
    if (!result.songs.length) {
      // An extra source can reveal blocked credits even without a new batch.
      apply({ ...result, songs: batch.filter(s => result.allowed.has(Number(s.id))) })
      return false
    }
    if (batch.length || displayed.size) number++
    seen = previous
    displayed.clear()
    apply(result)
    return true
  }
  function past() {
    // Include songs displayed before a size/slider change on this batch.
    return new Set([...seen, ...displayed, ...batch.map(s => Number(s.id))])
  }
  refresh()
  return {
    options, data, picked, includeOriginals: false, filtering: false,
    setExclusions(next) {
      const previous = picked.size
      exclusions = next
      refresh()
      return previous - picked.size
    },
    get size() { return picked.size },
    get batch() { return batch },
    markDisplayed() {
      // A rank computed before the first render is not a view. Remember only
      // the variants actually shown when filters or the batch size change.
      for (const song of batch) displayed.add(Number(song.id))
    },
    get number() { return number },
    get loading() { return loading },
    get hasPrevious() { return seen.size > 0 },
    refresh,
    next() {
      const previous = past()
      return advance(previous, rank(previous))
    },
    async nextBatch({ api, signal, delay, onProgress }) {
      if (loading || this.filtering) return { changed: false, busy: true }
      throwIfAborted(signal)
      loading = true
      try {
        const previous = past()
        let result = rank(previous)
        const before = picked.size
        let extra
        if (result.songs.length < options.limit && data.continuation) {
          try {
            extra = await collectEvidence({
              originals: data.originals, continuation: data.continuation, api, signal, delay, onProgress,
            })
          } catch (error) {
            throwIfAborted(signal)
            if (!result.songs.length || [401, 403, 409].includes(error.status) || error.name === 'AbortError')
              throw error
            // Keep the cursor for retry. A temporary outage shouldn't hide
            // an otherwise useful, partially filled local batch.
            return { changed: advance(previous, result), removed: before - picked.size, failed: 1 }
          }
          throwIfAborted(signal)
          data.evidence.push(...extra.evidence)
          data.continuation = extra.continuation
          data.seedCount = extra.seedCount
          result = rank(previous)
        }
        const changed = advance(previous, result)
        return { changed, removed: before - picked.size, failed: extra?.failed || 0 }
      } finally {
        loading = false
      }
    },
    toggle(song, checked) {
      if (checked && allowed.has(Number(song.id))) picked.set(Number(song.id), song)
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
