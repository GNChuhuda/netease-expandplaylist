import test from 'node:test'
import assert from 'node:assert/strict'
import { createDiscovery, discover } from '../web/discovery.mjs'

const local = { delay: 0, api: assert.fail }
const recent = new Date().getUTCFullYear()
const song = (id, releaseYear = 2000, popularity = 98) => ({
  id, name: '曲目' + id, albumId: id, artists: [{ id }], releaseYear, popularity,
})
const ids = songs => songs.map(s => s.id)

test('同一公开歌单被多首原曲找到时只查一次，曲风归属正确且仅在均衡模式参与排序', async () => {
  const lists = [91, 92, 93]
  const styles = new Map([[92, ['爵士']], [93, ['电子', '舞曲']]])
  const reads = []
  const data = await discover({
    source: { id: 90, count: 2 }, delay: 0,
    api(method, body) {
      if (method === 'related') return { playlists: lists.map(id => ({ id })) }
      if (method !== 'tracks') return { songs: [] }
      if (!body.publicOnly) return { songs: [song(1), song(2)], total: 2 }
      reads.push(body.id)
      return { songs: [song(body.id)], styleTags: styles.get(body.id) }
    },
  })
  assert.deepEqual(reads, lists)
  assert.equal(data.evidence.length, 6)
  for (const row of data.evidence) {
    assert.equal(row.kind, 'related')
    assert.deepEqual(row.styleTags, styles.get(row.sourceId))
  }
  // All three tracks have identical relevance. Two tags still get one bonus.
  const plain = createDiscovery(data)
  assert.equal(plain.options.balanced, false)
  assert.equal(plain.balanceSummary, null)
  assert.deepEqual(ids(plain.batch), lists)
  const balanced = createDiscovery(data, { preferences: { balanced: true } })
  assert.equal(balanced.batch[0].id, 92)
})

test('均衡开关使预备排序失效，回看按原模式统计，手动排除只统计可见行且保留已选', async () => {
  const songs = [song(10), song(11), song(12), song(13), song(14, recent, 30), song(15)]
  const state = createDiscovery({
    originals: [song(1)], evidence: [{ kind: 'similar', seedId: 1, sourceId: 1, songs }],
  }, { preferences: { limit: 2 } })
  state.markDisplayed()
  state.toggle(state.batch[0], true)
  await state.prefetch(local)
  assert.equal(state.preparedCount, 2)
  state.queueSettings({ balanced: true })
  assert.equal(state.preparedCount, null)
  await state.prefetch(local)
  assert.deepEqual(ids(state.batch), [10, 11])
  assert.equal(state.balanceSummary, null)
  await state.nextBatch(local)
  state.markDisplayed()
  // Track 14 was below the original cut. It fills the recent and low bands.
  assert.deepEqual(ids(state.batch), [12, 14])
  const summary = { total: 2, old: 1, recent: 1, hot: 1, low: 1, unknownHeat: 0, unknownYear: 0 }
  assert.deepEqual(state.balanceSummary, summary)
  state.toggle(state.batch[1], true)
  state.queueSettings({ balanced: false })
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch), [13, 15])
  assert.equal(state.balanceSummary, null)
  assert.ok(state.goToBatch(2))
  assert.deepEqual(state.balanceSummary, summary)
  state.setManual(new Set([14]), new Set())
  assert.deepEqual(ids(state.batch), [12])
  assert.deepEqual(state.balanceSummary, { ...summary, total: 1, recent: 0, low: 0 })
  assert.deepEqual(ids(state.selectedResult().songs), [10, 14])
  assert.ok(state.goToBatch(1))
  assert.equal(state.balanceSummary, null)
  state.setManual(new Set(), new Set())
  assert.ok((await state.nextBatch(local)).cached)
  assert.deepEqual(ids(state.batch), [12, 14])
  assert.deepEqual(state.balanceSummary, summary)
})

test('数量已满但缺低热度时才补查，一次最多三张已有公开歌单，共不超过八轮', async () => {
  const lists = Array.from({ length: 10 }, (_, n) => 91 + n)
  const calls = []
  function api(method, body) {
    calls.push([method, body])
    if (method === 'related') return { playlists: lists.map(id => ({ id })) }
    if (method !== 'tracks') return { songs: [] }
    if (!body.publicOnly) return { songs: [song(1)], total: 1 }
    const { id, offset, limit } = body
    const songs = Array.from({ length: limit }, (_, i) => song(id * 1000 + offset + i, i % 2 ? 2000 : recent))
    return { songs, total: 500, nextOffset: offset + limit, styleTags: ['摇滚'] }
  }
  // One seed suppresses source-variety refills. Every page has enough songs.
  const data = await discover({ source: { id: 90, count: 1 }, delay: 0, api })
  const state = createDiscovery(data, { preferences: { limit: 10 } })
  calls.length = 0
  await state.prefetch({ api, delay: 0 })
  assert.equal(state.preparedCount, 10)
  assert.equal(calls.length, 0)
  const complete = structuredClone(data)
  for (const row of complete.evidence) {
    for (const track of row.songs) if (track.releaseYear === recent) track.popularity = 30
  }
  const covered = createDiscovery(complete, { preferences: { balanced: true, limit: 10 } })
  await covered.prefetch({ api, delay: 0 })
  assert.equal(covered.preparedCount, 10)
  assert.equal(calls.length, 0)
  state.queueSettings({ balanced: true })
  for (let round = 1; round <= 9; round++) {
    state.markDisplayed()
    await state.prefetch({ api, delay: 0 })
    await state.prefetch({ api, delay: 0 })
    assert.equal(calls.length, Math.min(round, 8) * 3)
    assert.equal(state.preparedCount, 10)
    assert.ok((await state.nextBatch(local)).changed)
    const { old, recent, hot, low } = state.balanceSummary
    assert.ok(old >= 2 && recent >= 2)
    assert.equal(hot, 10)
    assert.equal(low, 0)
  }
  for (const [method, body] of calls) {
    assert.equal(method, 'tracks')
    assert.equal(body.publicOnly, true)
    assert.ok(lists.includes(body.id))
    assert.ok(body.limit <= 80 && body.offset + body.limit <= 200)
  }
  assert.ok(data.evidence.some(row => row.offset && row.styleTags?.includes('摇滚')))
  assert.equal(data.continuation, null)
})
