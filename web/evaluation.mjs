import { baselineRecommendations, chooseSeeds, rankRecommendations } from './recommend.mjs'

const validId = id => Number.isSafeInteger(Number(id)) && Number(id) > 0

// Assign each album once in order of first appearance. Never split siblings
// across training and held-out tracks, even when they are far apart.
export function splitAlbums(originals, unavailableIds = []) {
  const albums = new Map()
  const seen = new Set(unavailableIds.map(Number))
  const train = [], heldOut = []
  for (const song of originals) {
    if (!validId(song?.id) || !validId(song.albumId) || seen.has(Number(song.id))) continue
    seen.add(Number(song.id))
    const album = Number(song.albumId)
    if (!albums.has(album)) albums.set(album, albums.size % 5 === 2 ? heldOut : train)
    albums.get(album).push(song)
  }
  if (albums.size < 3) throw new Error('评估至少需要 3 张不同专辑的可用歌曲。')
  return { train, heldOut }
}

function metrics(songs, targets, k) {
  let hits = 0, dcg = 0, ideal = 0
  for (let i = 0; i < Math.min(k, targets.size); i++) ideal += 1 / Math.log2(i + 2)
  songs.forEach((song, index) => {
    if (targets.has(Number(song.id))) {
      hits++
      dcg += 1 / Math.log2(index + 2)
    }
  })
  return {
    count: songs.length,
    hits,
    recall: hits / targets.size,
    ndcg: dcg / ideal,
    newArtistRate: songs.filter(song => song.newArtist).length / (songs.length || 1),
    fillRate: songs.length / k,
  }
}

export function evaluateCase({ originals, id, evidence, unavailableIds = [] }, k = 30) {
  if (!validId(id) || !Number.isSafeInteger(k) || k < 1) throw new Error('评估参数无效。')
  const blocked = new Set(unavailableIds.map(Number))
  const { train, heldOut } = splitAlbums(originals, unavailableIds)
  for (const song of originals) if (!validId(song.albumId)) blocked.add(Number(song.id))
  const seeds = new Set(chooseSeeds(train, 12).map(song => Number(song.id)))
  const allowed = evidence.filter(row =>
    seeds.has(Number(row.seedId)) && validId(row.sourceId) && row.songs.length &&
    (row.kind !== 'related' || Number(row.sourceId) !== Number(id)) &&
    (row.kind !== 'similar' || Number(row.sourceId) === Number(row.seedId)),
  )
  // Neither method sees the held-out tracks as examples or exclusions.
  const options = { originals: train, evidence: allowed, unavailableIds: [...blocked], limit: k }
  const { candidateIds, songs } = baselineRecommendations(options)
  const model = rankRecommendations(options)
  const targets = new Set(heldOut.map(song => Number(song.id)))
  const reachableCount = candidateIds.filter(id => targets.has(Number(id))).length
  return {
    k,
    trainCount: train.length,
    heldOutCount: targets.size,
    seedCount: seeds.size,
    coveredSeeds: new Set(allowed.map(row => Number(row.seedId))).size,
    candidateCount: candidateIds.length,
    reachableCount,
    candidateRecall: reachableCount / targets.size,
    model: metrics(model, targets, k),
    baseline: metrics(songs, targets, k),
  }
}
