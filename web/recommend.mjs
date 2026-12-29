import { mixBalanced } from './balance.mjs'

// All identities, scores and explanations are computed locally from this
// playlist and the supplied lists. No random sampling or listening history.
function id(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

const normalize = text => String(text || '').normalize('NFKC').toLowerCase().trim()
const count = (map, key) => map.get(key) || 0
const increment = (map, key) => map.set(key, count(map, key) + 1)
const size = limit => Math.max(0, Math.floor(Number(limit) || 0))

// Strip edition labels, keeping meaningful subtitles like "(Part II)".
function title(name) {
  let text = normalize(name)
  const edition = /\b(?:live|acoustic|remix|remaster(?:ed)?|instrumental|demo|cover)\b|^feat\.|伴奏|现场|翻唱|重制|原唱|纯音乐|演唱会/u
  const suffix = /(?:[([【]([^()[\]【】]+)[)\]】]|[-–—]([^()[\]【】–—-]+))$/u
  while (text) {
    const part = text.match(suffix)
    if (!part?.index || !edition.test((part[1] || part[2]).trim())) break
    text = text.slice(0, part.index).trim()
  }
  return text.replace(/\s+/g, '')
}

function credits(song) {
  if (Array.isArray(song.artists)) {
    const list = song.artists.filter(a => id(a?.id) || normalize(a?.name))
    if (list.length) return list
  }
  return normalize(song.artist).split(/\s+\/\s+|、/).filter(Boolean).map(name => ({ name }))
}

// Fill missing IDs from unambiguous names only. Never merge two different
// numeric artist IDs just because the artists have the same display name.
function catalog(songs) {
  const aliases = new Map()
  for (const song of songs) {
    for (const artist of credits(song)) {
      const name = normalize(artist.name)
      const key = id(artist.id)
      if (!name || !key) continue
      if (!aliases.has(name)) aliases.set(name, key)
      else if (aliases.get(name) !== key) aliases.set(name, null)
    }
  }
  return songs.map(song => {
    const artists = [...new Set(credits(song).map(artist => {
      const name = normalize(artist.name)
      return id(artist.id) || aliases.get(name) || 'artist/' + name
    }))]
    const albumName = normalize(song.album)
    const album = id(song.albumId) || (albumName && artists.length
      ? JSON.stringify([artists[0], albumName]) : null)
    const track = title(song.name)
    const versions = track ? artists.map(a => JSON.stringify([a, track])) : []
    return { song, id: id(song.id), artists, album, versions }
  })
}

function uniqueSongs(songs) {
  const unique = new Map()
  for (const song of songs) {
    const key = id(song?.id)
    if (key && !unique.has(key)) unique.set(key, song)
  }
  return unique
}

// Greedily cover frequent performers, new albums and distant parts of the
// playlist. Keeping the nearest selected position costs O(limit * n) time.
export function chooseSeeds(songs, limit = 12) {
  const entries = catalog([...uniqueSongs(songs).values()])
  const frequency = new Map()
  let peak = 1
  for (const { artists } of entries) {
    for (const artist of artists) {
      increment(frequency, artist)
      peak = Math.max(peak, frequency.get(artist))
    }
  }
  const performers = new Set()
  const albums = new Set()
  const versions = new Set()
  const distance = entries.map(() => entries.length)
  const seeds = []
  while (seeds.length < size(limit)) {
    let best = -1
    let winner = -1
    for (const [index, entry] of entries.entries()) {
      if (!distance[index] || entry.versions.some(key => versions.has(key))) continue
      const familiar = Math.max(0, ...entry.artists.map(a => frequency.get(a)))
      const fresh = entry.artists.some(a => !performers.has(a))
      const freshAlbum = entry.album && !albums.has(entry.album)
      const score = (fresh ? 4 : 0) + (freshAlbum ? 2 : 0)
        + familiar / peak + distance[index] / entries.length
      if (score > best) {
        best = score
        winner = index
      }
    }
    if (winner < 0) break
    const entry = entries[winner]
    seeds.push(entry.song)
    entry.artists.forEach(a => performers.add(a))
    entry.versions.forEach(key => versions.add(key))
    albums.add(entry.album)
    for (let i = 0; i < entries.length; i++) {
      distance[i] = Math.min(distance[i], Math.abs(i - winner))
    }
  }
  return seeds
}

const strengths = new Map([
  ['similar', 1], ['related', 0.75], ['artist', 0.8], ['popular', 0.6],
])

// Build the indexes once per ranking run. A UI checking multiple selections
// can pass Sets directly. Never retain preference data between calls.
function exclusionTest(rules, originals = [], evidence = []) {
  if (!rules) return null
  const index = values => values instanceof Set ? values : new Set(values)
  const songs = index(rules.songIds)
  let artists = index(rules.artistIds)
  // Resolve missing listening credits locally. A liked song or manually
  // hidden track alone must never mark its artist as previously heard.
  if (rules.requireArtist && rules.listeningIds?.size) {
    artists = new Set(artists)
    function addCredits(song) {
      if (!rules.listeningIds.has(id(song?.id))) return
      for (const credit of credits(song)) if (id(credit.id)) artists.add(id(credit.id))
    }
    for (const song of originals) addCredits(song)
    for (const row of evidence) if (Array.isArray(row.songs)) row.songs.forEach(addCredits)
  }
  const albums = index(rules.albumIds)
  const requireArtist = rules.requireArtist || artists.size > 0
  const requireAlbum = rules.requireAlbum || albums.size > 0
  if (!songs.size && !requireArtist && !requireAlbum) return null
  const missingOrBlocked = (set, key) => !key || set.has(key) || set.has(String(key))
  return song => {
    if (songs.size && missingOrBlocked(songs, id(song?.id))) return true
    if (requireAlbum && missingOrBlocked(albums, id(song?.albumId))) return true
    if (!requireArtist) return false
    if (song?.creditsIncomplete || !Array.isArray(song?.artists) || !song.artists.length) return true
    for (const artist of song.artists) {
      if (missingOrBlocked(artists, id(artist?.id))) return true
    }
    return false
  }
}

export function isExcluded(song, exclusions) {
  return exclusionTest(exclusions)?.(song) ?? false
}

function collect(originals, evidence, excluded, balanced) {
  const candidates = new Map()
  for (const { kind, seedId, sourceId, songs, offset = 0, styleTags } of evidence) {
    const seed = originals.get(id(seedId))
    const source = id(sourceId)
    if (!seed || !source || !strengths.has(kind) || !Array.isArray(songs)) continue
    if (kind === 'similar' && source !== id(seedId)) continue
    const list = kind + '/' + source
    for (const [index, song] of songs.entries()) {
      const key = id(song?.id)
      if (!key) continue
      if (!candidates.has(key)) candidates.set(key, { seeds: new Set(), ranks: new Map() })
      const candidate = candidates.get(key)
      // A second source can fill in missing catalogue metadata, but must
      // never replace the primary identity or relax an account exclusion.
      if (balanced && song.releaseYear) candidate.year ??= song.releaseYear
      if (balanced && song.popularity > 0) candidate.heat ??= song.popularity
      if (balanced && kind === 'related' && Array.isArray(styleTags)) {
        candidate.styles ??= new Set()
        for (const tag of styleTags) candidate.styles.add(tag)
      }
      // A second list may reveal a blocked co-artist missing from the first.
      if (excluded?.(song)) candidate.excluded = true
      candidate.seeds.add(id(seedId))
      if (kind === 'artist') candidate.fromArtist = true
      if (kind === 'popular') candidate.fromOriginal = true
      const rank = index + 1 + (kind === 'related' && Number.isSafeInteger(offset) && offset > 0 ? offset : 0)
      if (rank < (candidate.ranks.get(list) ?? Infinity)) candidate.ranks.set(list, rank)
      const match = strengths.get(kind) / Math.log2(2 + (rank - 1) / 4)
      const best = candidate.best
      if (!best || match > best.match ||
          (match === best.match && (id(seedId) < id(best.seed.id) ||
           (id(seedId) === id(best.seed.id) && source < best.source)))) {
        candidate.best = { kind, match, song, seed, source }
      }
    }
  }
  return candidates
}

function reason({ best, seeds, ranks }) {
  const title = Array.from(best.seed.name || '')
  const brief = title.length > 20 ? title.slice(0, 19).join('') + '…' : title.join('')
  const name = brief ? '《' + brief + '》' : '原曲'
  const label = {
    similar: name + '的相似歌曲',
    related: '来自' + name + '的相关歌单',
    artist: '来自相似歌曲的歌手 · 参考' + name,
    popular: '与' + name + '同一歌手',
  }[best.kind]
  if (seeds.size > 1) return label + ' · 与 ' + seeds.size + ' 首原曲相关'
  if (ranks.size > 1) return label + ' · ' + ranks.size + ' 个来源推荐'
  return label
}

// At e=0.5 the four weights are 40%, 25%, 20% and 15%. A single
// upstream list repeated for different seeds counts as one list.
function personalized(candidate, known, newArtist, e) {
  const { best, seeds, ranks } = candidate
  const overlap = 0.65 * Math.min(1, (seeds.size - 1) / 2)
    + 0.35 * Math.min(1, (ranks.size - 1) / 2)
  const affinity = known ? 1 : candidate.fromArtist ? 0.8 : 0
  const score = (0.50 - 0.20 * e) * best.match + 0.25 * overlap
    + (0.25 - 0.10 * e) * affinity + 0.30 * e * Number(newArtist)
  return Math.min(1, score)
}

function reciprocalRanks(candidate) {
  return [...candidate.ranks.values()].sort((a, b) => a - b)
    .reduce((sum, rank) => sum + 1 / (60 + rank), 0)
}

const byScore = (a, b) => b.score - a.score || a.id - b.id
const primarySeed = entry => id(entry.candidate.best.seed.id)

// A track has one primary explanation, even if several seeds found it.
// Rotate actual tracks, never reassign a shared candidate to another seed
// just to increase the number of explanations. Each bucket is score-sorted.
function mixSeeds(eligible, exposure, maximum, take) {
  const buckets = new Map()
  for (const entry of eligible) {
    const key = primarySeed(entry)
    if (!buckets.has(key)) buckets.set(key, { entries: [], index: 0, picked: 0, used: count(exposure, key) })
    buckets.get(key).entries.push(entry)
  }
  const all = [...buckets.values()]
  let filled = 0
  const remaining = b => b.index < b.entries.length
  function round(groups, until) {
    const active = groups.filter(remaining)
    active.sort((a, b) => a.picked - b.picked || a.used - b.used ||
      byScore(a.entries[a.index], b.entries[b.index]))
    for (const group of active) {
      if (filled >= until) return
      while (remaining(group)) {
        // A skipped collaboration or edition doesn't consume a turn.
        if (!take(group.entries[group.index++])) continue
        group.picked++
        filled++
        break
      }
    }
  }
  // Spread short lists over several batches. Spend the first part on
  // different seeds, then let deeper lists contribute additional tracks.
  round(all, Math.ceil(maximum * 0.55))
  const deep = all.filter(b => b.entries.length >= 8)
  const cap = Math.ceil(maximum / 7)
  for (let i = 0; i < cap && filled < maximum; i++) {
    round(deep.filter(b => b.picked < cap), maximum)
  }
  // Do not waste eligible songs when only a few sources remain.
  while (filled < maximum && all.some(remaining)) round(all, maximum)
}

function rank({
  originals = [], evidence = [], unavailableIds = [], exploration = 50, balanced = false,
  recentPercent, lowPercent,
  onlyNewArtists = false, excludeAlbums = true, limit = 30, seenIds = [], exclusions, seedExposure,
}, baseline) {
  const seeds = uniqueSongs(originals)
  const useBalance = balanced && !baseline
  const pool = collect(seeds, evidence, exclusionTest(exclusions, originals, evidence), useBalance)
  const blocked = new Set(Array.from(unavailableIds, id))
  const seen = new Set(Array.from(seenIds, id))
  const entries = catalog([...seeds.values(), ...Array.from(pool.values(), c => c.best.song)])
  const originalArtists = new Set()
  const originalAlbums = new Set()
  const versions = new Set()
  for (const entry of entries.slice(0, seeds.size)) {
    entry.artists.forEach(a => originalArtists.add(a))
    if (entry.album) originalAlbums.add(entry.album)
    entry.versions.forEach(k => versions.add(k))
  }
  // An alternate edition may have its own ID. Only infer versions from
  // credits and titles already present in the local candidate lists.
  const seenVersions = new Set()
  const entriesToRank = entries.slice(seeds.size)
  for (const entry of entriesToRank) {
    if (seen.has(entry.id)) entry.versions.forEach(k => seenVersions.add(k))
    if (pool.get(entry.id).excluded) entry.versions.forEach(k => versions.add(k))
  }
  const e = Number.isFinite(Number(exploration))
    ? Math.max(0, Math.min(100, Number(exploration))) / 100 : 0.5
  const eligible = []
  for (const entry of entriesToRank) {
    if (seeds.has(entry.id) || blocked.has(entry.id)) continue
    if (excludeAlbums && originalAlbums.has(entry.album)) continue
    if (entry.versions.some(k => versions.has(k))) continue
    const candidate = pool.get(entry.id)
    if (candidate.excluded) continue
    const known = candidate.fromOriginal || entry.artists.some(a => originalArtists.has(a))
    const newArtist = entry.artists.length > 0 && !known && !entry.song.creditsIncomplete
    if (onlyNewArtists && !newArtist) continue
    if (seen.has(entry.id) || entry.versions.some(k => seenVersions.has(k))) continue
    const score = baseline ? reciprocalRanks(candidate) : personalized(candidate, known, newArtist, e)
    if (useBalance) {
      const song = entry.song
      entry.song = { ...song }
      if (!song.releaseYear && candidate.year) entry.song.releaseYear = candidate.year
      if (!song.popularity && candidate.heat) entry.song.popularity = candidate.heat
    }
    eligible.push({ ...entry, score, newArtist, candidate })
  }
  eligible.sort(byScore)

  const singers = new Map()
  const albums = new Map()
  const songs = []
  const maximum = size(limit)
  function canTake({ artists, album, versions: editions }) {
    if (artists.some(a => count(singers, a) >= 3)) return false
    if (album && count(albums, album) >= 2) return false
    return !editions.some(k => versions.has(k))
  }
  function take(entry) {
    if (songs.length >= maximum || !canTake(entry)) return false
    const { song, artists, album, newArtist, score, candidate } = entry
    artists.forEach(a => increment(singers, a))
    if (album) increment(albums, album)
    entry.versions.forEach(k => versions.add(k))
    songs.push({ ...song, score, reason: reason(candidate), seedId: primarySeed(entry), newArtist })
    return true
  }
  if (useBalance) mixBalanced(eligible, maximum, seedExposure, canTake, take, { recentPercent, lowPercent })
  else if (!baseline && seedExposure) mixSeeds(eligible, seedExposure, maximum, take)
  else {
    for (const entry of eligible) {
      if (songs.length >= maximum) break
      take(entry)
    }
  }
  return { songs, candidateIds: eligible.map(entry => entry.id) }
}

export function rankBatch(options) {
  return rank(options, false)
}

export function rankRecommendations(options) {
  return rankBatch(options).songs
}

// Plain reciprocal rank fusion, sharing exactly the same exclusions and caps.
export function baselineRecommendations(options) {
  const { songs, candidateIds } = rank(options, true)
  return { songs, candidateIds }
}
