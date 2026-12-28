import { readFileSync } from 'node:fs'
import { chooseSeeds } from '../web/recommend.mjs'
import { evaluateCase, splitAlbums } from '../web/evaluation.mjs'

// An invented catalog, independent of the held-out labels. Similarity uses
// fixed offsets, related lists share a shelf, and each artist has five albums.
function example() {
  const catalog = Array.from({ length: 240 }, (_, i) => ({
    id: i + 1,
    albumId: Math.floor(i / 2) + 1,
    artists: [{ id: Math.floor(i / 2) % 24 + 1 }],
  }))
  function lookup({ id: seedId, albumId, artists }) {
    const shelf = Math.floor((albumId - 1) / 8)
    const singer = artists[0].id
    const by = id => catalog.filter(s => s.artists[0].id === id)
    const near = [1, -2, 5, -1, 9, -8, 3, 6, 17, -3]
      .map((offset, i) => catalog[((albumId + offset + 119) % 120) * 2 + i % 2])
    return [
      { kind: 'similar', seedId, sourceId: seedId, songs: near },
      { kind: 'related', seedId, sourceId: shelf + 901, songs: catalog.slice(shelf * 16, shelf * 16 + 16) },
      { kind: 'artist', seedId, sourceId: singer % 24 + 1, songs: by(singer % 24 + 1) },
      { kind: 'popular', seedId, sourceId: singer, songs: by(singer) },
    ]
  }
  const lists = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    [3, 6, 40, 9, 13, 22, 35, 76, 52, 69],
    [4, 28, 52, 76, 100, 6, 30, 54, 78, 102],
    [15, 16, 18, 20, 50, 55, 56, 61, 75, 87, 97],
  ]
  return lists.map((albums, i) => {
    const originals = albums.flatMap((a, j) =>
      j % 3 === 1 ? [catalog[a * 2], catalog[a * 2 + 1]] : [catalog[a * 2 + j % 2]])
    const seeds = chooseSeeds(splitAlbums(originals).train, 12)
    // Simulate partial provider coverage on the last playlist.
    const evidence = i === 3 ? seeds.slice(0, 2).map(seed => lookup(seed)[0]) : seeds.flatMap(lookup)
    return { id: i + 1, originals, evidence }
  })
}

function valid(id) {
  return Number.isSafeInteger(id) && id > 0
}

function validate(data) {
  const song = s => valid(s.id) && valid(s.albumId) && Array.isArray(s.artists) &&
    s.artists.length > 0 && s.artists.every(a => valid(a.id))
  const songs = list => Array.isArray(list) && list.every(song)
  const row = r => ['similar', 'related', 'artist', 'popular'].includes(r.kind) &&
    valid(r.sourceId) && valid(r.seedId) && songs(r.songs)
  const playlist = p => valid(p.id) && songs(p.originals) &&
    Array.isArray(p.evidence) && p.evidence.every(row) && (p.unavailableIds ?? []).every(valid)
  if (data.version !== 1 || !Array.isArray(data.playlists) || !data.playlists.length ||
      !data.playlists.every(playlist)) throw new Error()
  return data.playlists
}

function report(playlists) {
  const results = playlists.map(p => evaluateCase(p))
  const mean = fn => results.reduce((sum, r) => sum + fn(r), 0) / results.length
  const pct = fn => (mean(fn) * 100).toFixed(1) + '%'
  const k = results[0].k
  console.log('歌单数', results.length, ' · 按歌单等权平均')
  console.log('种子有返回', pct(r => r.coveredSeeds / (r.seedCount || 1)),
    ' · 候选可达率', pct(r => r.candidateRecall))
  console.log(['方法', 'Recall@' + k, 'NDCG@' + k, '陌生歌手占比', '填充率'].join('\t'))
  for (const [method, title] of [['baseline', 'RRF 基线'], ['model', '默认推荐']]) {
    console.log([title, pct(r => r[method].recall), mean(r => r[method].ndcg).toFixed(3),
      pct(r => r[method].newArtistRate), pct(r => r[method].fillRate)].join('\t'))
  }
}

try {
  const path = process.argv[2]
  const playlists = path ? validate(JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8'))) : example()
  console.log(path ? '本地快照回放（仅输出汇总）' : '虚构示例，仅验证评估流程，不代表真实推荐效果。')
  report(playlists)
} catch {
  // File paths and malformed JSON snippets may contain private information.
  console.error('评估失败。请检查本地文件格式及每张歌单是否至少含 3 张有效专辑，详见 RECOMMENDATION_EVAL.md。')
  process.exitCode = 1
}
