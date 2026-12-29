import assert from 'node:assert/strict'
import test from 'node:test'
import { needsBalance, summarizeBalance } from '../web/balance.mjs'
import { rankBatch, baselineRecommendations } from '../web/recommend.mjs'

const year = new Date(Date.now() + 8 * 3600000).getUTCFullYear()
const song = (id, releaseYear, popularity) => ({
  id, name: '曲目' + id, artists: [{ id, name: '歌手' + id }], albumId: id, releaseYear, popularity,
})
const source = (seedId, songs) => ({ kind: 'similar', seedId, sourceId: seedId, songs })
const originals = [song(1), song(2), song(3), song(4)]
const balanced = { originals, balanced: true }
const ids = songs => songs.map(s => s.id)

test('分档边界以北京时间为准，未知、未来、0 和中间档都不能冒充小众或经典', () => {
  const rows = [
    song(10, year - 10, 90), song(11, year - 2, 50), song(12, year, 100),
    song(13, year - 9, 51), song(14, year - 3, 89), song(15, 1955, 1),
    song(16, 0, 0), song(17, year + 1, 101), song(18), song(19, null, -1),
  ]
  assert.deepEqual(summarizeBalance(rows), {
    total: 10, old: 2, recent: 2, hot: 2, low: 2, unknownYear: 4, unknownHeat: 4,
  })
  assert.equal(needsBalance(rows), false)
  assert.equal(needsBalance(rows.slice(1)), true)
})

test('均衡是自选排序，每档可以重叠，10、30、50、100 首均不缩减或放宽限制', () => {
  const evidence = [
    source(1, Array.from({ length: 140 }, (_, i) => song(100 + i, 2004, 100))),
    source(2, Array.from({ length: 140 }, (_, i) => song(300 + i, year, 15))),
    source(3, Array.from({ length: 140 }, (_, i) => song(500 + i, year - 5, 70))),
    source(4, Array.from({ length: 140 }, (_, i) => song(700 + i, 2010, 45))),
  ]
  for (const limit of [10, 30, 50, 100]) {
    const input = { originals, evidence, limit }
    const first = rankBatch(input)
    assert.deepEqual(rankBatch({ ...input, balanced: false }), first)
    assert.deepEqual(baselineRecommendations({ ...input, balanced: true }), baselineRecommendations(input))
    const result = rankBatch({ ...input, balanced: true })
    assert.deepEqual(result.candidateIds, first.candidateIds)
    assert.equal(result.songs.length, limit)
    assert.equal(needsBalance(result.songs), false)
    assert.deepEqual(rankBatch({ ...input, balanced: true }), result)
    assert.equal(new Set(ids(result.songs)).size, limit)
  }
})

test('稀缺的类别也必须通过账户、历史、原专辑、歌手和版本过滤，短缺时用合格曲补齐', () => {
  const rows = Array.from({ length: 10 }, (_, i) => song(20 + i, year - 1, 15))
  rows[0].albumId = 1
  rows[1].artists.push({ id: 99 })
  rows[2].artists = [{ id: 1 }]
  rows[3].creditsIncomplete = true
  rows[4].albumId = 555
  rows[5].artists = [{ id: 204 }]
  rows[5].name = '已出现 (Live)'
  const seen = { ...song(100), artists: [{ id: 204 }], name: '已出现' }
  const backup = Array.from({ length: 20 }, (_, i) => song(200 + i, 2000, 95))
  const result = rankBatch({
    ...balanced, onlyNewArtists: true, limit: 10, unavailableIds: [26],
    exclusions: { songIds: [27], artistIds: [99], albumIds: [555] }, seenIds: [100, 28, 29],
    evidence: [source(1, [...rows, seen, ...backup])],
  })
  assert.equal(result.songs.length, 10)
  assert.ok(result.songs.every(s => s.id >= 200))
  assert.equal(summarizeBalance(result.songs).low, 0)
})

test('同一候选的不同来源可补齐资料，全缺失时照常推荐且不修改原始对象', () => {
  const missing = Object.freeze(song(100))
  const extra = song(100, year, 20)
  const evidence = [source(1, [missing, song(101)]), source(2, [extra])]
  const result = rankBatch({ ...balanced, evidence })
  assert.equal(result.songs[0].seedId, 1)
  assert.equal(result.songs[0].releaseYear, year)
  assert.equal(result.songs[0].popularity, 20)
  assert.equal(missing.releaseYear, undefined)
  const noData = rankBatch({ ...balanced, evidence: evidence.slice(0, 1) })
  assert.equal(noData.songs.length, 2)
  assert.equal(summarizeBalance(noData.songs).unknownHeat, 2)
})

test('来源风格只提供弱信号，相同分数下优先引入未覆盖的标签', () => {
  const evidence = ['摇滚', '摇滚', '民谣'].map((tag, i) => ({
    kind: 'related', seedId: 1, sourceId: 30 + i, styleTags: [tag], songs: [song(20 + i)],
  }))
  assert.deepEqual(ids(rankBatch({ ...balanced, evidence, limit: 2 }).songs), [20, 22])
  assert.deepEqual(ids(rankBatch({ originals, evidence, limit: 2 }).songs), [20, 21])
})

test('按剩余数量分配紧缺档位，跨批无重复并保留合作歌手和专辑配额', () => {
  const evidence = [source(1, [
    ...Array.from({ length: 5 }, (_, n) => song(20 + n, year, 20)),
    ...Array.from({ length: 90 }, (_, n) => song(100 + n, 2000, 100)),
  ])]
  const seenIds = new Set()
  for (let i = 0; i < 3; i++) {
    const result = rankBatch({ ...balanced, evidence, limit: 10, seedExposure: new Map([[1, 10]]), seenIds })
    assert.equal(result.songs.length, 10)
    assert.ok(summarizeBalance(result.songs).recent > 0)
    ids(result.songs).forEach(id => seenIds.add(id))
  }
  assert.equal(seenIds.size, 30)
  const repeats = Array.from({ length: 15 }, (_, i) => {
    const row = song(600 + i, year, 20)
    if (i < 6) row.artists.push({ id: 35 })
    if (i >= 6 && i < 12) row.albumId = 430
    return row
  })
  const { songs } = rankBatch({ ...balanced, evidence: [source(1, repeats)] })
  assert.equal(songs.filter(s => s.artists.some(a => a.id === 35)).length, 3)
  assert.equal(songs.filter(s => s.albumId === 430).length, 2)
})
