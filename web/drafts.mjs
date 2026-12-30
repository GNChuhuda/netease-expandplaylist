import { ALBUM_TYPES } from './expand.mjs'
import { PROFILES } from './profiles.mjs'

const LIMIT = 10 * 1024 * 1024
const validId = id => Number.isSafeInteger(id) && id > 0
const validIds = ids => Array.isArray(ids) && ids.every(validId) && new Set(ids).size === ids.length
const validPercent = n => Number.isFinite(n) && n >= 0 && n <= 100 && n % 5 === 0
const validProfile = key => typeof key === 'string' && Object.hasOwn(PROFILES, key)
const validText = (value, max) => typeof value === 'string' && value.length <= max
function check(ok) {
  if (!ok) throw new Error('选歌草稿格式无效，请选择拾音保存的草稿 JSON 文件。')
}

// Detect an accidental account switch without writing the account ID. This
// is not encryption or proof of origin. Treat the whole file as untrusted.
export async function accountTag(user, salt = crypto.randomUUID()) {
  const id = Number(user?.id)
  if (!validId(id)) throw new Error('请先登录网易云音乐。')
  const input = new TextEncoder().encode('shiyin:account:' + salt + ':' + id)
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return { salt, digest: Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('') }
}

export async function matchesAccount(user, tag) {
  if (!validId(Number(user?.id)) || !validText(tag?.salt, 128) || !tag.salt ||
      !validText(tag.digest, 64) || !/^[a-f0-9]{64}$/.test(tag.digest)) return false
  return (await accountTag(user, tag.salt)).digest === tag.digest
}

function ratios(value) {
  check(value && [value.recentPercent, value.lowPercent].every(v => v === null || validPercent(v)))
  return { recentPercent: value.recentPercent, lowPercent: value.lowPercent }
}

function preferences(value) {
  check(value && validProfile(value.profile) && validPercent(value.exploration) &&
    [10, 30, 50, 100].includes(value.limit) &&
    [value.excludeAlbums, value.onlyNewArtists, value.balanced].every(v => typeof v === 'boolean'))
  const { profile, exploration, limit, excludeAlbums, onlyNewArtists, balanced } = value
  return { profile, exploration, limit, excludeAlbums, onlyNewArtists, balanced, ...ratios(value) }
}

// Both directions use the same field allowlist. No artwork URLs, API
// responses, scores, evidence, unviewed candidates or account filters.
function track(song) {
  check(validId(song?.id) && validText(song.name, 1024) && song.name.trim() &&
    validText(song.artist ?? '', 3000) && validText(song.album ?? '', 1024) &&
    (song.albumId == null || validId(song.albumId)) && (song.seedId == null || validId(song.seedId)))
  const artists = song.artists ?? []
  check(Array.isArray(artists) && artists.length <= 20)
  return {
    id: song.id, name: song.name, artist: song.artist ?? '', album: song.album ?? '',
    albumId: song.albumId ?? null, seedId: song.seedId, newArtist: song.newArtist === true,
    artists: artists.map(artist => {
      check(validId(artist?.id) && validText(artist.name ?? '', 256))
      return { id: artist.id, name: artist.name || '未知歌手' }
    }),
    ...(song.creditsIncomplete ? { creditsIncomplete: true } : {}),
    ...(Number.isInteger(song.releaseYear) && song.releaseYear >= 1900 && song.releaseYear <= 9999
      ? { releaseYear: song.releaseYear } : {}),
    ...(Number.isFinite(song.popularity) && song.popularity >= 0 && song.popularity <= 100
      ? { popularity: song.popularity } : {}),
  }
}

function snapshot(state) {
  const { batches, number, preferences: settings } = state.draftSnapshot()
  const rows = new Map(state.picked)
  const pages = batches.map(({ songs, profile, balance }) => {
    for (const song of songs) rows.set(Number(song.id), song)
    return { ids: songs.map(s => Number(s.id)), profile, balance }
  })
  return {
    selectedIds: [...state.picked.keys()], includeOriginals: state.includeOriginals,
    preferences: preferences(settings), batches: pages, number,
    songs: Array.from(rows.values(), track),
  }
}

export async function serializeDraft({ user, mode, source, cache, name = '' }) {
  const custom = mode === 'custom'
  const selection = custom ? cache?.selection : cache?.discovery
  if (!selection?.size) throw new Error('请先勾选歌曲，再保存草稿。')
  const fusion = source?.fusion
  const view = cache.pickerView
  check((!fusion && (custom || mode === 'discover')) ||
    (mode === 'fusion' && ['mix', 'weighted'].includes(fusion?.operation)))
  const draft = {
    format: 'shiyin-draft', version: 1, mode, name: name.slice(0, 40),
    sourceIds: (fusion?.sources || [source]).map(s => Number(s.id)),
    ...(fusion ? { operation: fusion.operation, weights: [...fusion.weights] } : {}),
    ...(custom ? {
      selectedIds: selection.list('selected').map(s => Number(s.id)),
      albumTypes: [...(cache.albumTypes || [])],
      view: view?.view === 'albums' ? 'albums' : 'songs',
      kind: view?.kind || 'all',
      page: view?.query ? 0 : view?.pages?.[view?.view] || 0,
    } : { ...snapshot(selection), selectedOnly: !!cache.selectedOnly }),
  }
  // Capture visible state before yielding. The caller checks that the same
  // signed-in view is still open before downloading the file.
  draft.owner = await accountTag(user)
  const text = JSON.stringify(draft)
  if (new Blob([text]).size > LIMIT) throw new Error('草稿超过 10 MB，请减少勾选或重排首批后再保存。')
  return text
}

function restoreRecommendations(value, selectedIds) {
  check(Array.isArray(value.songs) && Array.isArray(value.batches) && value.batches.length &&
    validId(value.number) && value.number <= value.batches.length &&
    typeof value.includeOriginals === 'boolean')
  const catalog = new Map()
  for (const entry of value.songs) {
    const song = track(entry)
    check(!catalog.has(song.id))
    catalog.set(song.id, { ...song, reason: '来自选歌草稿' })
  }
  const displayed = new Set()
  const batches = value.batches.map(page => {
    check(validProfile(page?.profile) && validIds(page.ids) && page.ids.length <= 100)
    const songs = page.ids.map(id => {
      check(catalog.has(id) && !displayed.has(id))
      displayed.add(id)
      return catalog.get(id)
    })
    return { songs, profile: page.profile, balance: page.balance === null ? null : ratios(page.balance) }
  })
  check(selectedIds.every(id => catalog.has(id)))
  return {
    batches, number: value.number, picked: selectedIds.map(id => catalog.get(id)),
    preferences: preferences(value.preferences), includeOriginals: value.includeOriginals,
  }
}

export async function readDraft({ file, user, playlists }) {
  if (file?.size > LIMIT) throw new Error('草稿文件不能超过 10 MB。')
  let value
  try { value = JSON.parse(await file.text()) } catch { check(false) }
  check(value?.format === 'shiyin-draft' && value.version === 1 &&
    ['custom', 'discover', 'fusion'].includes(value.mode) && validText(value.name, 40) &&
    validIds(value.sourceIds) && validIds(value.selectedIds) && value.selectedIds.length)
  if (!await matchesAccount(user, value.owner))
    throw new Error('此草稿与当前账号不匹配，请使用保存草稿时的网易云账号。')
  const library = new Map(playlists.map(item => [Number(item.id), item]))
  const sources = value.sourceIds.map(id => library.get(id))
  if (sources.some(item => !item?.count))
    throw new Error('来源歌单已不在当前列表中或已清空，请刷新歌单后重试。')
  const { mode, name, selectedIds } = value
  const draft = { mode, sources, operation: null, weights: [], albumTypes: [], name,
    selectedIds, selectedCount: selectedIds.length }
  if (mode === 'fusion') {
    const { operation, weights } = value
    check(sources.length >= 2 && ['mix', 'weighted'].includes(operation) &&
      Array.isArray(weights) && weights.length === sources.length &&
      weights.every(w => Number.isFinite(w) && w > 0 && w <= 100))
    check(operation === 'mix' ? weights.every(w => w === 1)
      : Math.abs(weights.reduce((total, w) => total + w, 0) - 100) < 1e-6)
    draft.operation = operation
    draft.weights = weights
  } else check(sources.length === 1)
  if (mode === 'custom') {
    const { albumTypes, view, kind = 'all', page = 0 } = value
    check(Array.isArray(albumTypes) && new Set(albumTypes).size === albumTypes.length &&
      albumTypes.every(k => typeof k === 'string' && Object.hasOwn(ALBUM_TYPES, k)) &&
      ['albums', 'songs'].includes(view) && ['all', 'original', 'added', 'selected'].includes(kind) &&
      Number.isSafeInteger(page) && page >= 0)
    return { ...draft, albumTypes, view, kind, page }
  }
  return { ...draft, ...restoreRecommendations(value, selectedIds), selectedOnly: value.selectedOnly === true }
}
