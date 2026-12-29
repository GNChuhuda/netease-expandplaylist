import { classifyAlbum } from './expand.mjs'

export const PROFILES = Object.freeze({
  default: { label: '综合推荐', description: '兼顾原曲相似度、歌单交集和新歌手。' },
  precise: { label: '精准推荐', description: '优先挑选多首原曲共同指向、相关歌单曲风接近的作品。' },
  deep: { label: '深度搜索', description: '多查相似歌曲和公开歌单，寻找陌生歌手的低热度作品。用时稍长。' },
  gems: { label: '沧海遗珠', description: '优先找原歌单歌手的非热门作品。' },
  nostalgia: { label: '怀旧时光', description: '优先推荐发行至少十年的作品。' },
  ost: { label: '原声探索', description: '从专辑名和曲名中寻找影视、动漫和游戏原声。' },
  surprise: { label: '惊喜发现', description: '从不同曲风的相关歌单中寻找原歌单以外的歌手。' },
})

export const profileKey = key => typeof key === 'string' && Object.hasOwn(PROFILES, key) ? key : 'default'

// Keep source budgets explicit. Deep search widens both the set of seeds
// and the number of public playlists examined. No profile reads account data.
const searches = {
  default:   { seeds: 12, related: 3, lists: 3, page: 40, artists: 3, familiar: 2 },
  precise:   { seeds: 12, related: 5, lists: 4, page: 40, artists: 1, familiar: 1 },
  deep:      { seeds: 16, related: 5, lists: 5, page: 80, artists: 4, familiar: 0 },
  gems:      { seeds: 12, related: 4, lists: 4, page: 80, artists: 0, familiar: 5 },
  nostalgia: { seeds: 12, related: 4, lists: 4, page: 80, artists: 2, familiar: 2 },
  ost:       { seeds: 12, related: 5, lists: 5, page: 80, artists: 2, familiar: 1 },
  surprise:  { seeds: 12, related: 5, lists: 5, page: 60, artists: 4, familiar: 0 },
}
export const searchPlan = profile => searches[profileKey(profile)]

const isOld = song => Number.isInteger(song.releaseYear) && song.releaseYear >= 1900 &&
  song.releaseYear <= new Date(Date.now() + 8 * 3600000).getUTCFullYear() - 10
const lowHeat = song => Number.isFinite(song.popularity) && song.popularity > 0 && song.popularity <= 50
const notHot = song => Number.isFinite(song.popularity) && song.popularity > 0 && song.popularity < 90
const isScore = song => classifyAlbum({ name: song.album }).includes('ost') ||
  classifyAlbum({ name: song.name }).includes('ost') ||
  /主[题題]曲|片[头頭尾]曲|[动動][画畫]插曲|[游遊][戏戲]插曲|オープニングテーマ|エンディングテーマ/.test(song.name || '')

export function seedPreference(profile, song) {
  switch (profile) {
    case 'nostalgia': return isOld(song) ? 3 : 0
    case 'ost': return isScore(song) ? 4 : 0
    case 'deep':
    case 'gems': return lowHeat(song) ? 2 : 0
    default: return 0
  }
}

// Each public playlist contributes each style only once, even when several
// original songs point to it or we have read more than one page.
export function styleSupport(evidence) {
  const sources = new Map()
  for (const row of evidence) {
    if (row.kind !== 'related' || !Array.isArray(row.styleTags)) continue
    for (const tag of row.styleTags) {
      if (!sources.has(tag)) sources.set(tag, new Set())
      sources.get(tag).add(Number(row.sourceId))
    }
  }
  const peak = Math.max(1, ...Array.from(sources.values(), ids => ids.size))
  return new Map(Array.from(sources, ([tag, ids]) => [tag, ids.size / peak]))
}

// Profiles are preferences. Preserve relevance and fall back to qualified
// songs when the catalog lacks the requested years, heat or soundtrack data.
export function profileScore(profile, base, candidate, song, known, fresh, styles) {
  const tags = candidate.styles || []
  switch (profile) {
    case 'precise': {
      const support = Math.max(0, ...Array.from(tags, tag => styles.get(tag) || 0))
      const shared = Math.min(1, (candidate.seeds.size - 1 + candidate.ranks.size - 1) / 3)
      return 0.40 * base + 0.15 * candidate.best.match + 0.28 * shared + 0.17 * support
    }
    case 'deep':
      return 0.43 * base + 0.30 * Number(fresh) + 0.27 * Number(lowHeat(song))
    case 'gems':
      return 0.39 * base + 0.35 * Number(known) + (known && notHot(song) ? (lowHeat(song) ? 0.26 : 0.18) : 0)
    case 'nostalgia':
      return 0.49 * base + 0.51 * Number(isOld(song))
    case 'ost':
      return 0.45 * base + 0.55 * Number(isScore(song))
    case 'surprise': {
      const uncommon = Math.max(0, ...Array.from(tags, tag => 1 - styles.get(tag)))
      return 0.45 * base + 0.27 * Number(fresh) + (tags.size ? 0.10 : 0) + 0.18 * uncommon
    }
    default: return base
  }
}

export function needsProfileSearch(profile, songs) {
  switch (profile) {
    case 'deep': return songs.filter(s => s.newArtist && lowHeat(s)).length < songs.length / 2
    case 'gems': return songs.filter(s => !s.newArtist && notHot(s)).length < songs.length / 2
    case 'nostalgia': return songs.filter(isOld).length < songs.length / 2
    case 'ost': return songs.filter(isScore).length < songs.length / 2
    default: return false
  }
}
