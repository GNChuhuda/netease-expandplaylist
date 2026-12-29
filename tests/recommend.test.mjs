import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseSeeds, rankRecommendations, baselineRecommendations, isExcluded } from '../web/recommend.mjs'

function song(id, artist = id, albumId = id, name = '歌曲' + id) {
  return {
    id, name, albumId,
    artist: '歌手' + artist,
    artists: [{ id: artist, name: '歌手' + artist }],
  }
}
const ids = songs => songs.map(s => Number(s.id))
const originals = [song(1), song(2), song(3)]
const similar = (seedId, ...songs) => ({ kind: 'similar', seedId, sourceId: seedId, songs })
const rank = (evidence, options) => rankRecommendations({ originals, evidence, ...options })

test('代表曲覆盖常见歌手、不同专辑和列表前中后段，选择可复现', () => {
  const ordered = Array.from({ length: 25 }, (_, i) => song(i + 1))
  assert.deepEqual(ids(chooseSeeds(ordered, 3)), [1, 25, 13])
  assert.equal(chooseSeeds(ordered).length, 12)
  const repeated = [song(1), song(2, 2), song(3, 2), song(4, 2), song(5, 3)]
  assert.deepEqual(chooseSeeds(repeated, 3).map(s => s.artist), ['歌手2', '歌手3', '歌手1'])
  const solo = [song(1, 1, 7), song(2, 1, 8), song(3, 1, 7)]
  assert.deepEqual(ids(chooseSeeds(solo, 2)), [1, 2])
  assert.deepEqual(chooseSeeds(ordered, 0), [])
  assert.deepEqual(chooseSeeds([]), [])
})

test('同一 ID 只选一次，同歌手版本不重复入选，缺专辑与歌手数组也可用', () => {
  const source = [
    { id: '4', name: 'Ｓｕｎ', artist: 'Name' },
    { id: 4, name: '不同标签', artist: '第二人' },
    { id: 5, name: 'Sun（Live）', artist: 'name' },
    { id: 6, name: 'Sun', artist: '另一位' },
    { id: 0 }, null,
  ]
  assert.deepEqual(ids(chooseSeeds(source)), [4, 6])
})

test('排除原曲、原专辑、不可用和已见 ID，数据不足不放宽限制', () => {
  const list = [similar(1, song('1'), song(4, 4, '2'), song(5), song(6), song('6'), song(-1))]
  const filters = { unavailableIds: ['5'], seenIds: new Set([6]), limit: 100 }
  assert.deepEqual(rank(list, filters), [])
  assert.deepEqual(ids(rank(list, { ...filters, excludeAlbums: false })), [4])
  assert.deepEqual(rank(list, { limit: 0 }), [])
  assert.deepEqual(rank(list, { originals: [] }), [])
  assert.deepEqual(rank([{ ...similar(2, song(6)), sourceId: 1 }, similar(100, song(7))]), [])
})

test('按歌手 ID 与规范化标题去重，保留翻唱者、同名不同 ID 歌手及有效副标题', () => {
  const anchor = song(1, 1, 1, '月 色')
  const evidence = [similar(1,
    { id: 10, name: '月色（Live）', artist: '歌手1' },
    song(11, 1, 11, '月色 - Remastered'),
    song(12, 1, 12, '月色 (Part II)'),
    song(13, 4, 13, '月色'),
    song(14, 4, 14, '月色【伴奏版】'),
    { ...song(15, 5), artists: [{ id: 1, name: '别名' }], name: '月色' },
    song(16, 1, 16, '月色 (2018 Remaster) - Live'),
    song(17, 1, 17, '月 色（夜空 Remix）'),
  )]
  assert.deepEqual(ids(rank(evidence, { originals: [anchor] })), [12, 13])
  const namesake = { ...song(20, 1, 5, '月色'), artists: [{ id: 5, name: '歌手1' }] }
  assert.deepEqual(ids(rank([similar(1, namesake)], { originals: [anchor] })), [20])
})

test('合作作品计入所有歌手的配额，同一专辑最多两首，未知专辑互不挤占', () => {
  const duets = Array.from({ length: 6 }, (_, i) => {
    const item = song(10 + i)
    item.artists.push({ id: 42 })
    return item
  })
  const album = [song(20, 20, 55), song(21, 21, '55'), song(22, 22, 55)]
  const unknown = [song(30, 30, 0), song(31, 31, null), song(32, 32, '')]
  const evidence = [similar(1, ...duets, ...album, ...unknown)]
  assert.deepEqual(ids(rank(evidence)), [10, 11, 12, 20, 21, 30, 31, 32])
  const baseline = baselineRecommendations({ originals, evidence })
  assert.deepEqual(ids(baseline.songs), ids(rank(evidence)))
  assert.equal(baseline.candidateIds.length, 12)
})

test('只看新歌手排除合作原唱、歌手未知和原歌手来源，缺 ID 时按名字匹配', () => {
  const duet = song(10)
  duet.artists.push({ id: '1', name: '艺名' })
  const list = [similar(1, duet, { id: 11, artist: '歌手2 / 未知' }, { id: 12 }, song(13)),
    { kind: 'popular', sourceId: 3, seedId: 3, songs: [song(14, 3)] }]
  assert.deepEqual(ids(rank(list, { onlyNewArtists: true })), [13])
  const results = rank(list)
  assert.deepEqual(ids(results.filter(r => r.newArtist)), [13])
  assert.match(results.find(r => r.id === 14).reason, /歌曲3/)
})

test('探索程度只改变排序，熟悉端和探索端优先不同，平衡时按四项权重计分', () => {
  const evidence = [similar(1, song(10, 1)), similar(2, song(11, 11))]
  assert.deepEqual(ids(rank(evidence, { exploration: 0 })), [10, 11])
  assert.deepEqual(ids(rank(evidence, { exploration: 100 })), [11, 10])
  assert.deepEqual(rank(evidence, { exploration: 120 }), rank(evidence, { exploration: 100 }))
  const [known, fresh] = rank(evidence)
  assert.ok(Math.abs(known.score - 0.60) < 1e-10)
  assert.ok(Math.abs(fresh.score - 0.55) < 1e-10)
  assert.equal(fresh.reason, '《歌曲2》的相似歌曲')
})

test('多曲共同命中可以超过单路第一名，重复列表不加分，证据乱序不改变输出', () => {
  const list = similar(1, song(10), song('11'), song(11))
  const extra = { kind: 'related', seedId: 3, sourceId: 45, songs: [song(11)] }
  const evidence = [list, similar(2, song(11)), extra]
  const snapshot = structuredClone(evidence)
  const results = rank(evidence)
  assert.deepEqual(ids(rank([list])), [10, 11])
  assert.deepEqual(ids(results), [11, 10])
  assert.match(results[0].reason, /3 首原曲/)
  assert.ok(results.every(s => s.score > 0 && s.score <= 1))
  assert.deepEqual(results, rank([...evidence].reverse()))
  assert.deepEqual(results, rank([...evidence, list, extra]))
  assert.deepEqual(snapshot, evidence)
})

test('相似歌曲歌手与相关歌单提供可追溯的理由，不暗示官方歌手相似度', () => {
  const evidence = [
    { kind: 'artist', seedId: 2, sourceId: 45, songs: [song(10, 45)] },
    { kind: 'related', seedId: 1, sourceId: 46, songs: [song(11)] },
  ]
  const [artist, related] = rank(evidence)
  assert.match(artist.reason, /相似歌曲/)
  assert.doesNotMatch(artist.reason, /相似歌手/)
  assert.match(related.reason, /歌曲1.*相关歌单/)
  assert.ok(Math.abs(artist.score - (0.40 * 0.8 + 0.20 * 0.8 + 0.15)) < 1e-10)
})

test('基线按各个独立列表的倒数名次求和，重复来源只计最佳名次', () => {
  const evidence = [
    similar(1, song(10), song(11)),
    { kind: 'related', seedId: 3, sourceId: 56, songs: [song(11)] },
    { kind: 'related', seedId: 2, sourceId: 56, songs: [song(1), song(11)] },
  ]
  const result = baselineRecommendations({ originals, evidence, limit: 1 })
  assert.deepEqual(result.candidateIds, [11, 10])
  assert.deepEqual(ids(result.songs), [11])
  assert.equal(result.songs[0].score, 1 / 61 + 1 / 62)
  assert.equal(result.songs[0].newArtist, true)
})

test('只有歌曲和歌手 ID 时仍能去重、限制歌手数和识别原歌手', () => {
  const minimal = (id, singer) => ({ id, artists: [{ id: singer }] })
  const tracks = Array.from({ length: 6 }, (_, i) => minimal(i + 2, i ? 2 : 1))
  const evidence = [similar(1, ...tracks)]
  const options = { originals: [minimal(1, 1)], onlyNewArtists: true }
  assert.deepEqual(ids(rank(evidence, options)), [3, 4, 5])
})

test('未设置或清空账号偏好时，推荐和基线排序、分数、理由保持一致', () => {
  const evidence = [similar(1, { id: 10 }, song(11), song(12, 2))]
  const options = { originals, evidence }
  const exclusions = { songIds: [], artistIds: new Set(), albumIds: [], requireArtist: false }
  assert.equal(isExcluded({ id: 10 }), false)
  assert.equal(isExcluded({ id: 10 }, exclusions), false)
  assert.deepEqual(rank(evidence, { exclusions }), rank(evidence))
  assert.deepEqual(baselineRecommendations({ ...options, exclusions }), baselineRecommendations(options))
})

test('候选歌曲按歌曲、专辑与全部合作歌手过滤，兼容数组、Set 和数值字符串', () => {
  const duet = song('40', 50, '60')
  duet.artists.push({ id: '51' })
  assert.equal(isExcluded(duet, { songIds: [40] }), true)
  assert.equal(isExcluded(duet, { albumIds: new Set([60]) }), true)
  assert.equal(isExcluded(duet, { artistIds: ['50'] }), true)
  const preferences = { artistIds: new Set([51]) }
  assert.equal(isExcluded(duet, preferences), true)
  preferences.artistIds.clear()
  assert.equal(isExcluded(duet, preferences), false)
  assert.equal(isExcluded(duet, { songIds: [50], artistIds: [60], albumIds: [40] }), false)
})

test('仅对启用的维度严格核对 ID，缺失或不完整的合作歌手资料不会被名称推断放行', () => {
  const unknown = { id: 10, artist: '歌手1', album: '某专辑' }
  assert.equal(isExcluded(unknown, { songIds: [9] }), false)
  for (const exclusions of [{ artistIds: [9] }, { requireArtist: true }]) {
    assert.equal(isExcluded(unknown, exclusions), true)
    assert.equal(isExcluded({ ...unknown, artists: [] }, exclusions), true)
    assert.equal(isExcluded({ ...unknown, artists: [{ id: 5 }, { name: '歌手2' }] }, exclusions), true)
    assert.equal(isExcluded({ ...unknown, artists: [{ id: 5 }] }, exclusions), false)
  }
  for (const exclusions of [{ albumIds: new Set([9]) }, { requireAlbum: true }]) {
    assert.equal(isExcluded(unknown, exclusions), true)
    assert.equal(isExcluded({ ...unknown, albumId: 0 }, exclusions), true)
    assert.equal(isExcluded({ ...unknown, albumId: 5 }, exclusions), false)
  }
  const evidence = [similar(1, unknown, song(11, 1, null), song(12))]
  assert.deepEqual(ids(rank(evidence, { exclusions: { requireArtist: true } })), [11, 12])
  assert.deepEqual(ids(rank(evidence, { exclusions: { requireAlbum: true } })), [12])
})

test('账号偏好在两种排序占用歌手、专辑及结果名额前生效，保留原始来源名次', () => {
  const duet = song(11, 70, 90)
  duet.artists.push({ id: 80 })
  const evidence = [similar(1, song(10, 70, 90), duet, song(12, 70, 91),
    song(13, 70, 90), song(14, 70, 90), song(15, 70, 92), song(16))]
  const exclusions = { songIds: [10], artistIds: new Set([80]), albumIds: [91] }
  const options = { originals, evidence, exclusions, limit: 3, excludeAlbums: false }
  const recommendations = rankRecommendations(options)
  const baseline = baselineRecommendations(options)
  assert.deepEqual(ids(recommendations), [13, 14, 15])
  assert.deepEqual(ids(baseline.songs), [13, 14, 15])
  assert.deepEqual(baseline.candidateIds, [13, 14, 15, 16])
  assert.equal(baseline.songs[0].score, 1 / 64)
  assert.equal(recommendations[0].score, 0.40 / Math.log2(2 + 3 / 4) + 0.15)
})

test('不同来源的同一首歌只要有一次命中屏蔽歌手，就不会被另一份资料重新推荐', () => {
  const duet = song(10)
  duet.artists.push({ id: 23 })
  const evidence = [similar(1, song(10)), similar(2, song(11), duet)]
  const exclusions = { artistIds: [23] }
  assert.deepEqual(ids(rank(evidence, { exclusions })), [11])
  assert.deepEqual(ids(rank([...evidence].reverse(), { exclusions })), [11])
  assert.deepEqual(ids(rank(evidence)), [10, 11])
})

test('从可查播放歌曲补齐歌手，红心、单曲排除不误伤其他歌，缺失合作歌手时保守排除', () => {
  const evidence = [similar(1, song(20, 4), song(21, 4), song(22, 5), song(23, 5),
    { ...song(24, 6), creditsIncomplete: true }, song(25, 2), song(26, 7))]
  const exclusions = {
    requireArtist: true, artistIds: new Set(), listeningIds: new Set([2, 20]), songIds: new Set([2, 20, 22]),
  }
  assert.deepEqual(ids(rank(evidence, { exclusions })), [23, 26])
  assert.equal(exclusions.artistIds.size, 0)
  assert.deepEqual(ids(rank(evidence, { exclusions: { songIds: [20, 22] } })).sort(), [21, 23, 24, 25, 26])
  assert.ok(!ids(rank(evidence, { onlyNewArtists: true })).includes(24))
})

test('账号排除或前一批出现的歌会拦住可识别的同歌手版本，不拦其他歌手同名曲', () => {
  const evidence = [similar(1, song(8, 4, 8, '月色（Live）'), song(9, 5, 9, '月色'), song(10, 4, 10, '月色'))]
  assert.deepEqual(ids(rank(evidence, { seenIds: [10] })), [9])
  assert.deepEqual(ids(rank(evidence, { exclusions: { songIds: [10] } })), [9])
})

test('相关歌单后页的第一首沿用全歌单名次', () => {
  const first = { kind: 'related', seedId: 1, sourceId: 50, songs: [song(10)] }
  const later = { ...first, offset: 40, songs: [song(9)] }
  assert.deepEqual(ids(rank([later, first])), [10, 9])
  assert.equal(baselineRecommendations({ originals, evidence: [later] }).songs[0].score, 1 / 101)
})

test('换批后给之前很少展示的原曲优先机会，不给重复来源虚增贡献', () => {
  const originals = Array.from({ length: 18 }, (_, i) => song(i + 1))
  const rows = originals.map(s => similar(s.id, song(500 + s.id)))
  const seedExposure = new Map(originals.slice(0, 8).map(s => [s.id, 3]))
  const result = rank([...rows, ...rows], { originals, limit: 10, seedExposure })
  assert.equal(result.length, 10)
  assert.deepEqual(result.map(s => s.seedId), originals.slice(8).map(s => s.id))
  for (const row of result) {
    assert.equal(row.id, row.seedId + 500)
    assert.equal(row.reason, '《歌曲' + row.seedId + '》的相似歌曲')
  }
  assert.equal(seedExposure.size, 8)
})

test('单首原曲有大量候选时仍轮流取其他原曲，保留原有的过滤、歌手与专辑限制', () => {
  const originals = Array.from({ length: 10 }, (_, i) => song(i + 1))
  const dominant = similar(1, ...Array.from({ length: 100 }, (_, i) => song(200 + i)))
  const evidence = [dominant, ...originals.slice(1).map(s => similar(s.id,
    song(300 + s.id, 700), song(400 + s.id, 400 + s.id, 800), song(500 + s.id)))]
  const result = rank(evidence, {
    originals, limit: 10, seedExposure: new Map(), exclusions: { songIds: [202, 502] },
  })
  assert.equal(result.length, 10)
  assert.ok(new Set(result.map(s => s.seedId)).size >= 8)
  assert.ok(result.filter(s => s.seedId === 1).length <= 2)
  assert.ok(result.filter(s => s.artists[0].id === 700).length <= 3)
  assert.ok(result.filter(s => s.albumId === 800).length <= 2)
  assert.ok(result.every(s => ![202, 502].includes(s.id)))
})

test('主要参考按实际最强证据确定，不因之前出现过就把同一来源改写成其他原曲', () => {
  const shared = song(90)
  const result = rank([similar(1, shared), { kind: 'related', seedId: 2, sourceId: 55, songs: [shared] }],
    { limit: 10, seedExposure: new Map([[1, 30]]) })
  assert.equal(result.length, 1)
  assert.equal(result[0].seedId, 1)
  assert.match(result[0].reason, /歌曲1.*2 首原曲/)
})
