import test from 'node:test'
import assert from 'node:assert/strict'
import { needsBalance, summarizeBalance } from '../web/balance.mjs'
import { rankBatch } from '../web/recommend.mjs'

const year = new Date(Date.now() + 8 * 3600000).getUTCFullYear()
const track = (id, releaseYear, popularity) => ({
  id, name: '测试' + id, artists: [{ id }], albumId: id, releaseYear, popularity,
})
function sample(counts) {
  const bands = [[year, 10], [year, 95], [1999, 10], [1999, 95]]
  let id = 20
  const songs = counts.flatMap((n, i) => Array.from({ length: n }, () => track(id++, ...bands[i])))
  return { originals: [track(1)], evidence: [{ kind: 'similar', seedId: 1, sourceId: 1, songs }] }
}

test('识别两个比例需要的交集，不能让排第一的新歌占掉唯一可用的低热度名额', () => {
  // One recent/low candidate leads the list, but there is no old/hot song.
  // The exact 50/50 solution needs both recent/hot and both old/low tracks.
  const options = { ...sample([1, 2, 2, 0]), balanced: true, recentPercent: 50, lowPercent: 50, limit: 4 }
  const { songs } = rankBatch(options)
  assert.deepEqual(songs.map(s => s.id).sort(), [21, 22, 23, 24])
  assert.equal(needsBalance(songs, options), false)
})

test('穷举小候选池的可行交叉组合，无歌手或专辑冲突时，两条滑块同时满足', () => {
  // Construct each feasible target from a known allocation and leave some
  // extra high-ranking songs as distractors. Order is recent-low, recent-hot,
  // old-low, old-hot. This also exercises missing intersections and extremes.
  for (let a = 0; a <= 4; a++) {
    for (let b = 0; b <= 4 - a; b++) {
      for (let c = 0; c <= 4 - a - b; c++) {
        const counts = [a, b, c, 4 - a - b - c]
        for (let mask = 0; mask < 16; mask++) {
          const pool = sample(counts.map((n, i) => n + (mask & (1 << i) ? 3 : 0)))
          const { songs } = rankBatch({ ...pool, balanced: true, limit: 4,
            recentPercent: (a + b) * 25, lowPercent: (a + c) * 25 })
          const { recent, low } = summarizeBalance(songs)
          assert.deepEqual([songs.length, recent, low], [4, a + b, a + c])
        }
      }
    }
  }
})

test('各批量取整互补，明确选择 0% 不应触发自动补查', () => {
  const pool = sample([100, 100, 100, 100])
  for (const limit of [10, 30, 50, 100]) {
    for (const recentPercent of [0, 5, 35, 50, 95, 100]) {
      const lowPercent = 100 - recentPercent
      const options = { ...pool, limit, balanced: true, recentPercent, lowPercent }
      const { songs } = rankBatch(options)
      const { old, recent, hot, low } = summarizeBalance(songs)
      assert.equal(recent, Math.round(limit * recentPercent / 100))
      assert.equal(low, Math.round(limit * lowPercent / 100))
      assert.equal(old + recent, limit)
      assert.equal(hot + low, limit)
      assert.equal(needsBalance(songs, options), false)
      assert.equal(needsBalance(songs, { recentPercent: recentPercent < 50 ? 100 : 0, lowPercent }), true)
    }
  }
})

test('中间档和未知资料只能补位，目标冲突也不重复、不突破歌手或专辑上限', () => {
  const data = sample([7, 0, 0, 0])
  const rows = data.evidence[0].songs
  for (const song of rows) song.artists = [{ id: 90 }]
  rows.push(track(30, year - 4, 70), track(31), track(31))
  const result = rankBatch({ ...data, balanced: true, recentPercent: 100, lowPercent: 100, limit: 10 })
  assert.deepEqual(summarizeBalance(result.songs), {
    total: 5, old: 0, recent: 3, hot: 0, low: 3, unknownYear: 1, unknownHeat: 1,
  })
  assert.equal(new Set(result.songs.map(s => s.id)).size, 5)
})

test('关闭均衡或恢复自动均不残留手动目标', () => {
  const pool = sample([20, 20, 20, 20])
  const manual = { recentPercent: 0, lowPercent: 0 }
  assert.deepEqual(rankBatch({ ...pool, ...manual }), rankBatch(pool))
  const auto = { ...pool, balanced: true }
  assert.deepEqual(rankBatch({ ...auto, recentPercent: null, lowPercent: null }), rankBatch(auto))
  assert.deepEqual(rankBatch({ ...auto, recentPercent: NaN, lowPercent: '0' }), rankBatch(auto))
})
