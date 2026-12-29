import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { createDiscovery } from '../web/discovery.mjs'

const local = { delay: 0, api: assert.fail }
const year = new Date().getUTCFullYear()
const ids = songs => songs.map(s => s.id)
const song = id => ({ id, name: '曲目' + id, albumId: id, artists: [{ id }] })
const targets = (recentPercent, lowPercent) => ({ recentPercent, lowPercent })

// Each source has ten songs in every age × popularity combination. Rotate
// their original ranks so no one combination always has the strongest match.
function catalog() {
  const originals = Array.from({ length: 12 }, (_, i) => song(i + 1))
  const evidence = originals.map(({ id }) => ({
    kind: 'similar', seedId: id, sourceId: id,
    songs: Array.from({ length: 40 }, (_, i) => ({
      ...song(id * 100 + i),
      releaseYear: (id + i) % 2 ? year : 2000,
      popularity: (id + i) % 4 < 2 ? 30 : 98,
    })),
  }))
  return { originals, evidence }
}

function picker(preferences, data = catalog()) {
  return createDiscovery(data, { preferences: { limit: 10, balanced: true, ...preferences } })
}

function checkBatch(state, recentPercent, lowPercent) {
  assert.deepEqual(state.balancePreferences, targets(recentPercent, lowPercent))
  const rows = state.batch
  assert.equal(rows.length, 10)
  const recent = rows.filter(s => s.releaseYear === year).length
  const low = rows.filter(s => s.popularity === 30).length
  if (recentPercent === null) assert.ok(recent >= 2 && recent <= 8)
  else assert.equal(recent, recentPercent / 10)
  if (lowPercent === null) assert.ok(low >= 2 && low <= 8)
  else assert.equal(low, lowPercent / 10)
}

test('两项默认均未指定，单独设置一种比例时另一项保留自动均衡', async () => {
  const plain = createDiscovery(catalog())
  assert.equal(plain.options.recentPercent, null)
  assert.equal(plain.options.lowPercent, null)
  assert.equal(plain.balancePreferences, null)
  const state = picker()
  checkBatch(state, null, null)
  for (const [recent, low] of [[100, null], [null, 0], [null, null]]) {
    state.queueSettings(targets(recent, low))
    await state.nextBatch(local)
    checkBatch(state, recent, low)
  }
})

test('跨批沿用比例，切换后只重做预备批，已看批次各自保留目标、顺序和勾选', async () => {
  const state = picker(targets(80, 30))
  checkBatch(state, 80, 30)
  state.markDisplayed()
  state.toggle(state.batch[0], true)
  const first = ids(state.batch)
  await state.prefetch(local)
  await state.nextBatch(local)
  checkBatch(state, 80, 30)
  state.markDisplayed()
  const second = ids(state.batch)
  await state.prefetch(local)
  assert.equal(state.preparedCount, 10)
  state.queueSettings(targets(0, 100))
  assert.equal(state.preparedCount, null)
  await state.prefetch(local)
  checkBatch(state, 80, 30)
  assert.deepEqual(ids(state.batch), second)
  await state.nextBatch(local)
  checkBatch(state, 0, 100)
  const third = ids(state.batch)
  assert.equal(new Set([...first, ...second, ...third]).size, 30)
  state.queueSettings({ balanced: false })
  await state.nextBatch(local)
  assert.equal(state.balancePreferences, null)
  assert.ok(state.goToBatch(1))
  checkBatch(state, 80, 30)
  assert.deepEqual(ids(state.batch), first)
  assert.ok((await state.nextBatch(local)).cached)
  assert.deepEqual(ids(state.batch), second)
  state.toggle(state.batch[1], true)
  assert.ok(state.goToBatch(3))
  checkBatch(state, 0, 100)
  assert.deepEqual(ids(state.batch), third)
  assert.ok(state.goToBatch(4))
  assert.equal(state.balancePreferences, null)
  assert.deepEqual(ids(state.selectedResult().songs), [first[0], second[1]])
})

test('预查途中连续调整并点击换批，复用同一查询并按最后一组比例展示', async () => {
  const data = catalog()
  const last = data.evidence.pop()
  data.checked = new Set(data.evidence.map(row => row.seedId))
  data.seedCount = data.checked.size
  const state = picker(targets(0, 0), data)
  const first = ids(state.batch)
  const gate = Promise.withResolvers()
  const calls = []
  const pending = state.prefetch({
    delay: 0, api(method, body) { calls.push([method, body]); return gate.promise },
  })
  await flush()
  state.queueSettings(targets(50, 50))
  state.queueSettings(targets(100, 0))
  const next = state.nextBatch(local)
  const during = { ids: ids(state.batch), preferences: state.balancePreferences }
  gate.resolve({ songs: last.songs })
  await Promise.all([pending, next])
  assert.deepEqual(during, { ids: first, preferences: targets(0, 0) })
  assert.deepEqual(calls, [['similar', { id: last.seedId }]])
  assert.equal(state.number, 2)
  checkBatch(state, 100, 0)
})

test('重排首批应用待生效的比例，清除旧批次和预备结果但保留已选', async () => {
  const state = picker(targets(0, 100))
  await state.nextBatch(local)
  const picked = state.batch[0]
  state.toggle(picked, true)
  state.queueSettings(targets(100, 0))
  await state.prefetch(local)
  assert.equal(state.preparedCount, 10)
  state.refresh(true)
  checkBatch(state, 100, 0)
  assert.equal(state.latestNumber, 1)
  assert.equal(state.settingsPending, false)
  assert.equal(state.preparedCount, null)
  assert.equal(state.goToBatch(2), false)
  assert.deepEqual(ids(state.selectedResult().songs), [picked.id])
})

test('分别调整两个比例时，沿用待生效的过滤条件，也能明确清除过滤', async () => {
  const data = catalog()
  const state = picker({}, data)
  const recent = data.evidence.flatMap(row => row.songs).filter(s => s.releaseYear === year)
  state.queueSettings({ recentPercent: 80 }, { songIds: new Set(ids(recent)) })
  state.queueSettings({ lowPercent: 30 })
  await state.nextBatch(local)
  assert.deepEqual(state.balancePreferences, targets(80, 30))
  assert.equal(state.balanceSummary.recent, 0)
  assert.equal(state.balanceSummary.low, 3)
  state.queueSettings({ recentPercent: 60 }, null)
  state.queueSettings({ lowPercent: 40 })
  await state.nextBatch(local)
  checkBatch(state, 60, 40)
})

test('账号排除优先于比例，无法满足目标时仍保留已选并以合格曲目补足', async () => {
  const data = catalog()
  const state = picker(targets(100, 100), data)
  const picked = state.batch[0]
  state.toggle(picked, true)
  const all = data.evidence.flatMap(row => row.songs)
  const blocked = {
    artistIds: new Set(all.filter(s => s.releaseYear === year).map(s => s.artists[0].id)),
    albumIds: new Set(all.filter(s => s.popularity === 30).map(s => s.albumId)),
  }
  await state.prefetch(local)
  state.queueSettings(targets(100, 100), blocked)
  await state.prefetch(local)
  checkBatch(state, 100, 100)
  await state.nextBatch(local)
  assert.deepEqual(state.balancePreferences, targets(100, 100))
  assert.equal(state.batch.length, 10)
  assert.ok(state.batch.every(s => s.releaseYear === 2000 && s.popularity === 98))
  assert.deepEqual(ids(state.selectedResult().songs), [picked.id])
})
