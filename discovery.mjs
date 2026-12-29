import { isBackingTrack, readOriginals, throwIfAborted, wait } from './expand.mjs'
import { chooseSeeds, isExcluded, rankBatch } from './recommend.mjs'
import { evaluateCase, splitAlbums } from './evaluation.mjs'
import { balancePreferences, needsBalance, summarizeBalance } from './balance.mjs'
import { profileKey, searchPlan, needsProfileSearch } from './profiles.mjs'

const valid = id => Number.isSafeInteger(Number(id)) && Number(id) > 0
const artistIds = song => (song.artists || []).map(a => Number(a.id)).filter(valid)

// Stay below the Worker's 90 discovery requests per minute per tab, including
// first-batch and evaluation traffic. Store only timestamps, never song IDs.
const recentRequests = []
async function pace(signal, onPause) {
  while (true) {
    throwIfAborted(signal)
    const now = Date.now()
    while (recentRequests.length && recentRequests[0] <= now - 60000) recentRequests.shift()
    if (recentRequests.length < 84) {
      recentRequests.push(now)
      return
    }
    const ms = recentRequests[0] + 60000 - now
    onPause(Math.ceil(ms / 1000))
    await wait(ms, signal)
  }
}

// Keep every readable ID, including other editions, in the coverage queue.
function planSources(originals, sourceId, sourceIds, preferences) {
  const representatives = chooseSeeds(originals, searchPlan(preferences.profile).seeds, preferences)
    .map(s => Number(s.id))
  const order = new Set(representatives)
  for (const song of originals) if (valid(song?.id)) order.add(Number(song.id))
  return {
    sourceIds: new Set([sourceId, ...(sourceIds || [])].filter(valid).map(Number)),
    round: 0, representatives, order: [...order], relatedCount: 0,
    artists: new Map(), related: new Map(), pages: new Map(), queried: new Set(),
  }
}

function rememberArtists(artists, known, id, songs) {
  for (const song of songs) {
    for (const artist of artistIds(song)) {
      if (known.has(artist)) continue
      if (!artists.has(artist)) artists.set(artist, new Set())
      artists.get(artist).add(id)
    }
  }
}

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
  profile = 'default', sourceIds, sourceWeights, seedWeights,
}) {
  // Work on a copy so a cancelled or rate-limited refill can be retried.
  profile = profileKey(profile)
  const budget = searchPlan(profile)
  const plan = continuation ? structuredClone(continuation)
    : planSources(originals, sourceId, sourceIds, { profile, sourceWeights, seedWeights })
  const { artists, related, pages, queried } = plan
  const seeds = continuation ? [] : plan.representatives
  const checked = new Set()
  const lookups = continuation ? (profile === 'default' ? 1 : 2) : Math.min(seeds.length, budget.related)
  const search = plan.order.slice(plan.relatedCount, plan.relatedCount + lookups)
  const evidence = []
  const styles = new Map()
  const known = new Set(originals.flatMap(artistIds))
  const byId = new Map(originals.map(s => [Number(s.id), s]))
  let attempts = 0
  let failed = 0
  const errorsByMethod = new Map()
  const retriever = timed(api)
  const total = continuation ? 10 : seeds.length + budget.related + budget.lists + budget.artists + budget.familiar
  async function get(method, details, field, label) {
    throwIfAborted(signal)
    if (errorsByMethod.get(method) >= 3) return []
    if (attempts) await wait(delay, signal)
    if (delay) await pace(signal, seconds => onProgress({
      stage: 'candidates', label: '等待查询额度，约 ' + seconds + ' 秒后继续', done: attempts, total,
    }))
    onProgress({ stage: 'candidates', label, done: attempts++, total })
    try {
      const result = await retriever(method, details, signal)
      throwIfAborted(signal)
      if (!Array.isArray(result?.[field])) throw new Error('推荐来源返回的数据不完整')
      if (method === 'similar') checked.add(details.id)
      if (method === 'tracks') {
        if (Array.isArray(result.styleTags) && result.styleTags.length) styles.set(details.id, result.styleTags)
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
    if (!songs.length) return
    const styleTags = kind === 'related' && styles.get(sourceId)
    evidence.push({ kind, seedId: Number(seedId), sourceId, songs,
      ...(offset ? { offset } : {}), ...(styleTags ? { styleTags } : {}) })
  }
  for (const id of seeds) {
    const songs = await get('similar', { id }, 'songs', '寻找相似歌曲')
    add('similar', id, id, songs)
    rememberArtists(artists, known, id, songs)
  }
  for (const seedId of search) {
    const lists = await get('related', { id: seedId }, 'playlists', '寻找相关公开歌单')
    for (const list of lists) {
      const id = Number(list.id)
      if (plan.sourceIds.has(id)) continue
      if (!related.has(id)) related.set(id, new Set())
      related.get(id).add(seedId)
    }
  }
  // One contribution per actual source; keep links to its different seeds.
  const strongest = map => [...map].sort((a, b) => b[1].size - a[1].size)
  // A null offset marks an exhausted source. Surprise prioritizes fresh
  // public playlists over further pages of a source we have already seen.
  const pending = strongest(related).filter(([id]) => pages.get(id) !== null)
  const priority = id => profile !== 'surprise' && pages.get(id) === budget.page ? 0 : pages.has(id) ? 2 : 1
  pending.sort(([a], [b]) => priority(a) - priority(b))
  for (const [id, ids] of pending.slice(0, budget.lists)) {
    const offset = pages.get(id) ?? 0
    pages.set(id, null)
    const limit = continuation ? Math.min(80, 200 - offset) : budget.page
    const songs = await get('tracks', { id, limit, offset, publicOnly: true },
      'songs', '从公开歌单中寻找交集')
    for (const seedId of ids) add('related', seedId, id, songs, offset)
  }
  const nextArtists = strongest(artists).filter(([id]) => !queried.has(id))
  for (const [id, ids] of nextArtists.slice(0, Math.min(budget.artists, total - attempts))) {
    queried.add(id)
    const songs = await get('popular', { id }, 'songs', '探索相似歌曲的歌手')
    for (const seedId of ids) add('artist', seedId, id, songs)
  }
  let familiarCount = 0
  const familiar = continuation && profile === 'gems' ? plan.order : seeds
  for (const seedId of familiar) {
    if (familiarCount >= budget.familiar || attempts >= total) break
    const id = artistIds(byId.get(seedId))[0]
    if (!id || queried.has(id)) continue
    queried.add(id)
    const songs = await get('popular', { id }, 'songs', '寻找熟悉歌手的其他作品')
    add('popular', seedId, id, songs)
    familiarCount++
  }
  throwIfAborted(signal)
  if (!evidence.length && failed && (continuation || !checked.size)) throw new Error('推荐来源暂时不可用，请稍后再试。')
  plan.relatedCount += search.length
  if (continuation) plan.round++
  const more = plan.round < 8 && (
    plan.relatedCount < plan.order.length ||
    [...related.keys()].some(id => pages.get(id) !== null) ||
    (budget.artists > 0 && [...artists.keys()].some(id => !queried.has(id))) ||
    (profile === 'gems' && plan.order.some(key => {
      const id = artistIds(byId.get(key))[0]
      return id && !queried.has(id)
    }))
  )
  return {
    evidence, failed, continuation: more ? plan : null,
    ...(continuation ? {} : { checked, seedCount: checked.size }),
  }
}

// Stage results separately. Even a complete background scan must not change
// the current list when the user adjusts a filter, or disturb existing picks.
async function completeCoverage(data, pending, { api, signal, delay = 220, onProgress = () => {} }) {
  const { originals, checked } = data
  if (!checked) return
  const retrieve = timed(api)
  const total = originals.length
  function report(label = '逐首查找相似歌曲') {
    onProgress({ stage: 'coverage', label, done: checked.size, total })
  }
  let requests = 0
  for (const song of originals) {
    const id = Number(song.id)
    if (checked.has(id)) continue
    throwIfAborted(signal)
    if (requests++) await wait(delay, signal)
    if (delay) await pace(signal, s => report('等待查询额度，约 ' + s + ' 秒后继续'))
    report()
    const result = await retrieve('similar', { id }, signal)
    throwIfAborted(signal)
    if (!Array.isArray(result?.songs)) throw new Error('相似歌曲数据不完整')
    const songs = result.songs.filter(s => valid(s?.id))
    if (songs.length) pending.push({ kind: 'similar', sourceId: id, seedId: id, songs })
    checked.add(id)
    data.seedCount = checked.size
    report()
  }
  throwIfAborted(signal)
}

function commitCoverage(data, pending) {
  if (!pending.length) return
  const known = new Set(data.originals.flatMap(artistIds))
  for (const row of pending) {
    data.evidence.push(row)
    if (data.continuation) rememberArtists(data.continuation.artists, known, row.seedId, row.songs)
  }
  pending.length = 0
}

export async function discover(options) {
  const { source, seedWeights, sourceWeights, sourceIds } = options
  const { originals, unavailableCount = 0, unavailableIds = [] } = options.originals
    ? options : await readOriginals({ ...options, api: timed(options.api) })
  const result = await collectEvidence({ ...options, originals, sourceId: source?.id })
  return {
    originals, unavailableIds, unavailableCount, ...result,
    ...(sourceIds ? { sourceIds } : {}), ...(sourceWeights ? { sourceWeights } : {}),
    ...(seedWeights ? { seedWeights } : {}), profile: profileKey(options.profile),
  }
}

// Fetch a separate pool using ONLY the training split. Never pass the full
// playlist's candidate lists, artist choices or album filters to the experiment.
export async function assessDiscovery({ data, source, ...options }) {
  const { train } = splitAlbums(data.originals, data.unavailableIds)
  const { evidence, failed } = await collectEvidence({
    ...options, originals: train, sourceId: source.id, sourceIds: data.sourceIds, profile: 'default',
  })
  const summary = evaluateCase({
    id: source.id, originals: data.originals, unavailableIds: data.unavailableIds, evidence,
  }, 30)
  return { ...summary, failed }
}

export const defaultPreferences = Object.freeze({
  exploration: 50, excludeAlbums: true, onlyNewArtists: false, balanced: false, limit: 30,
  recentPercent: null, lowPercent: null, profile: 'default',
})

export function createDiscovery(data, { preferences, exclusions, draft } = {}) {
  const picked = new Map()
  // A pick belongs to its original batch even if a manual exclusion later
  // hides that row. Unchecking from the selected list uses the same batch.
  const pickedAt = new Map()
  const pickCounts = []
  const pending = []
  let seen = new Map()
  const displayed = new Map()
  const options = { ...defaultPreferences, profile: profileKey(data.profile), ...preferences }
  // Pending edits affect the next recommendations, never the user's picks.
  let nextSettings
  let manual
  // Archive only the ranked rows. The latest batch owns the continuation,
  // seen IDs and prepared result, regardless of which page is being viewed.
  const history = []
  let position = 0
  let batch = []
  // A restored latest batch is already a viewed page. Settings chosen on
  // import apply to future results, just like edits made while reviewing.
  let restoredLatest
  function latest() {
    return restoredLatest ?? {
      songs: batch, balance: balancePreferences(options), profile: profileKey(options.profile),
    }
  }
  let visible = []
  let loading = false
  let scan
  // Hold only one uncommitted batch. Public metadata survives local filter
  // edits, but its ranking must be recomputed after an edit.
  let staged
  let prepared
  function stageSources() {
    if (staged) return
    staged = { originals: data.originals, evidence: data.evidence, continuation: data.continuation }
    if (pending.length) {
      staged.evidence = data.evidence.slice()
      staged.continuation = structuredClone(data.continuation)
      commitCoverage(staged, pending.slice())
    }
  }
  function planBatch() {
    const previous = past()
    const result = rank(previous, true, staged.evidence, nextSettings)
    return { previous, result, failed: staged.failed || 0 }
  }
  async function build(job, delay) {
    const signal = job.controller.signal
    throwIfAborted(signal)
    const read = {
      api: (...args) => job.api(...args), delay, signal,
      onProgress(progress) {
        job.progress = progress
        job.onProgress?.(progress)
      },
    }
    if (!staged) {
      await completeCoverage(data, pending, read)
      throwIfAborted(signal)
      stageSources()
    }
    let plan = planBatch()
    const rows = plan.result.songs
    // A tighter filter can invalidate every song from a previously staged
    // page. Keep that metadata, but allow one more lookup under the new rules.
    const preferences = nextSettings?.preferences || options
    const needsMore = rows.length < preferences.limit || needsVariety(rows)
      || needsProfileSearch(preferences.profile, rows)
      || (preferences.balanced && needsBalance(rows, preferences))
    if (staged.continuation && (!rows.length || (!staged.supplemented && needsMore))) {
      let extra
      try {
        extra = await collectEvidence({
          originals: data.originals, continuation: staged.continuation, profile: preferences.profile, ...read,
        })
      } catch (error) {
        throwIfAborted(signal)
        if (!job.foreground || [401, 403, 409].includes(error.status) || error.name === 'AbortError')
          throw error
        // A filter may have changed before the click that joined the job.
        // Only fall back to local songs that still satisfy the latest rules.
        plan = planBatch()
        if (!plan.result.songs.length) throw error
        plan.failed = 1
      }
      if (extra) {
        throwIfAborted(signal)
        staged.evidence = staged.evidence.concat(extra.evidence)
        staged.continuation = extra.continuation
        staged.supplemented = true
        staged.failed = (staged.failed || 0) + extra.failed
        // Settings and manual exclusions may have changed during a lookup.
        plan = planBatch()
      }
    }
    throwIfAborted(signal)
    prepared = plan
  }
  async function prepare({ api, signal, delay, onProgress }, foreground) {
    throwIfAborted(signal)
    if (prepared) return
    let job = scan
    if (!job || job.controller.signal.aborted) {
      job = { controller: new AbortController(), api, onProgress, foreground }
      scan = job
      // A click can join the same lookup at either the initial coverage
      // stage or the optional public playlist/artist stage.
      job.promise = Promise.resolve().then(() => build(job, delay)).finally(() => {
        if (scan === job) scan = undefined
      })
    } else if (foreground) {
      job.foreground = true
      job.api = api
      job.onProgress = onProgress
      if (job.progress) onProgress?.(job.progress)
    }
    const stop = () => job.controller.abort()
    signal?.addEventListener('abort', stop, { once: true })
    try {
      await job.promise
      throwIfAborted(signal)
    } finally {
      signal?.removeEventListener('abort', stop)
    }
  }
  function rank(previous, mix = previous.size > 0, evidence = data.evidence, settings) {
    const seedExposure = new Map()
    for (const seed of previous.values()) seedExposure.set(seed, (seedExposure.get(seed) || 0) + 1)
    const rules = settings ? settings.exclusions : exclusions
    const combined = manual ? {
      ...rules,
      songIds: new Set([...(rules?.songIds || []), ...manual.songIds]),
      artistIds: new Set([...(rules?.artistIds || []), ...manual.artistIds]),
    } : rules
    return rankBatch({ ...data, evidence, ...(settings?.preferences || options), exclusions: combined, seenIds: previous.keys(),
      seedExposure: mix ? seedExposure : undefined })
  }
  function needsVariety(rows) {
    if (data.originals.length < 3 || rows.length < 3) return false
    const counts = new Map()
    for (const row of rows) counts.set(row.seedId, (counts.get(row.seedId) || 0) + 1)
    const target = Math.min(6, data.originals.length, rows.length)
    return counts.size < target || Math.max(...counts.values()) > Math.ceil(rows.length / 3)
  }
  function commitSettings() {
    if (!nextSettings) return
    Object.assign(options, nextSettings.preferences)
    exclusions = nextSettings.exclusions
    nextSettings = undefined
  }
  function countPick(id, index = position) {
    if (pickedAt.has(id)) return
    pickedAt.set(id, index)
    pickCounts[index] = (pickCounts[index] || 0) + 1
  }
  function showPage(index) {
    position = index
    const rows = history[position]?.songs ?? batch
    visible = manual ? rows.filter(song => !isExcluded(song, manual)) : rows
  }
  function goToBatch(number) {
    if (loading || this.filtering || !Number.isInteger(number) || number < 1 ||
        number > history.length + 1 || number === position + 1) return false
    showPage(number - 1)
    return true
  }
  function refresh(reset = false) {
    prepared = undefined
    if (reset) {
      commitSettings()
      restoredLatest = undefined
      seen.clear()
      displayed.clear()
      history.length = 0
      pickedAt.clear()
      pickCounts.length = 0
    }
    if (!restoredLatest) batch = rank(seen).songs
    showPage(restoredLatest ? position : history.length)
    return visible
  }
  function advance(previous, result) {
    if (!result.songs.length) return false
    if (restoredLatest || batch.length || displayed.size) history.push(latest())
    restoredLatest = undefined
    commitSettings()
    seen = previous
    displayed.clear()
    batch = result.songs
    showPage(history.length)
    return true
  }
  function past() {
    // Include songs displayed before a size/slider change on this batch.
    return new Map([...seen, ...displayed, ...batch.map(s => [Number(s.id), s.seedId])])
  }
  function consume() {
    const { previous, result, failed } = prepared
    data.evidence = staged.evidence
    if (staged.continuation !== undefined) data.continuation = staged.continuation
    pending.length = 0
    prepared = staged = undefined
    return { changed: advance(previous, result), failed }
  }
  if (draft) {
    const originals = new Set([...data.originals.map(s => Number(s.id)), ...(data.unavailableIds || []).map(Number)])
    const eligible = song => !originals.has(song.id) && !isBackingTrack(song)
    for (const song of draft.picked) {
      if (!eligible(song)) continue
      picked.set(song.id, song)
      // Picks can outlive a batch reset or disappear from a filtered page.
      seen.set(song.id, song.seedId)
    }
    for (const page of draft.batches) {
      const songs = page.songs.filter(eligible)
      for (const song of songs) {
        if (picked.has(song.id)) countPick(song.id, history.length)
        seen.set(song.id, song.seedId)
      }
      history.push({ ...page, songs })
    }
    restoredLatest = history.pop()
    batch = restoredLatest.songs
    showPage(draft.number - 1)
  } else refresh()
  return {
    options, data, picked, includeOriginals: draft?.includeOriginals ?? false, filtering: false,
    draftSnapshot() {
      return { batches: [...history, latest()], number: position + 1, preferences: nextSettings?.preferences || options }
    },
    queueSettings(preferences, rules = nextSettings ? nextSettings.exclusions : exclusions) {
      nextSettings = { preferences: { ...(nextSettings?.preferences || options), ...preferences }, exclusions: rules }
      prepared = undefined
    },
    get settingsPending() { return !!nextSettings },
    setManual(songIds, artistIds) {
      manual = songIds.size || artistIds.size ? { songIds, artistIds } : undefined
      if (this.hasForward || restoredLatest) {
        // While browsing, hide explicit exclusions without refilling or
        // reordering any saved batch, including the latest one.
        prepared = undefined
        showPage(position)
      } else refresh()
    },
    setExclusions(next) {
      exclusions = next
      refresh()
    },
    get size() { return picked.size },
    pickedInBatch(number) { return pickCounts[number - 1] || 0 },
    get batch() { return visible },
    get profile() { return (history[position] ?? latest()).profile },
    get balancePreferences() {
      return (history[position] ?? latest()).balance
    },
    get balanceSummary() {
      return this.balancePreferences ? summarizeBalance(visible) : null
    },
    get sourceCount() { return new Set(visible.map(s => s.seedId)).size },
    get needsScan() { return !!data.checked && data.seedCount < data.originals.length },
    get canExplore() { return this.needsScan || !!pending.length || !!data.continuation || !!this.preparedCount },
    get preparedCount() { return prepared?.result.songs.length ?? null },
    async prefetch(options) {
      if (!loading) await prepare(options, false)
    },
    discardPreparation() {
      scan?.controller.abort()
      prepared = staged = undefined
      nextSettings = manual = undefined
    },
    markDisplayed() {
      if (this.hasForward) return
      // A rank computed before the first render is not a view. Remember only
      // the variants actually shown when filters or the batch size change.
      for (const song of visible) {
        const id = Number(song.id)
        displayed.set(id, song.seedId)
        // After a reset, attribute retained picks only when they are shown
        // again, never to a batch still being prepared in the background.
        if (picked.has(id)) countPick(id)
      }
    },
    get number() { return position + 1 },
    get latestNumber() { return history.length + 1 },
    get loading() { return loading },
    get hasPrevious() { return position > 0 },
    get hasForward() { return position < history.length },
    goToBatch,
    refresh,
    next() {
      if (this.hasForward) return this.goToBatch(this.number + 1)
      if (loading || scan || this.needsScan || this.filtering) return false
      stageSources()
      prepared ??= planBatch()
      return consume().changed
    },
    async nextBatch({ api, signal, delay, onProgress }) {
      if (loading || this.filtering) return { changed: false, busy: true }
      throwIfAborted(signal)
      if (this.hasForward) return { changed: this.goToBatch(this.number + 1), cached: true, failed: 0 }
      loading = true
      try {
        if (!prepared) await prepare({ api, signal, delay, onProgress }, true)
        throwIfAborted(signal)
        return consume()
      } finally {
        loading = false
      }
    },
    toggle(song, checked) {
      // Only explicit unchecking can remove a pick, including a song that
      // no longer appears in the filtered recommendations.
      const id = Number(song.id)
      if (!checked) {
        picked.delete(id)
        const index = pickedAt.get(id)
        if (index !== undefined) {
          pickedAt.delete(id)
          pickCounts[index]--
        }
      } else if (!picked.has(id)) {
        const row = visible.find(item => Number(item.id) === id)
        if (row) {
          picked.set(id, row)
          countPick(id)
        }
      }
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
