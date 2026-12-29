import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { createDiscovery, discover } from '../web/discovery.mjs'

const song = id => ({ id, name: '歌曲' + id, albumId: id, artists: [{ id }] })
const ids = songs => songs.map(s => s.id)
const local = { delay: 0, api: assert.fail }

function picker() {
  let reads = 0
  const songs = [10, 11, 12, 13, 14, 15].map(song)
  const state = createDiscovery({
    originals: [song(1)], checked: new Set([1]), seedCount: 1,
    evidence: [{ kind: 'similar', seedId: 1, sourceId: 1, get songs() { reads++; return songs } }],
  })
  state.options.limit = 2
  state.refresh()
  return { state, readCount: () => reads }
}

test('连续预生成第二、三批，点击直接使用结果，不联网也不重新遍历候选', async () => {
  const { state, readCount } = picker()
  const shown = ids(state.batch)
  for (const current of [1, 2]) {
    state.markDisplayed()
    const before = state.batch
    assert.equal(state.preparedCount, null)
    await state.prefetch(local)
    assert.equal(state.preparedCount, 2)
    assert.equal(state.number, current)
    assert.equal(state.batch, before)
    const reads = readCount()
    state.toggle(before[0], true)
    assert.equal((await state.nextBatch(local)).changed, true)
    assert.equal(readCount(), reads)
    assert.equal(state.size, current)
    assert.equal(state.number, current + 1)
    shown.push(...ids(state.batch))
  }
  assert.deepEqual(shown, [10, 11, 12, 13, 14, 15])
  await state.prefetch(local)
  assert.equal(state.preparedCount, 0)
  assert.equal((await state.nextBatch(local)).changed, false)
  assert.deepEqual(ids(state.batch), [14, 15])
})

test('回看无需读取候选或再次排序，前进复用原批次，空结果不增加历史', async () => {
  const { state, readCount } = picker()
  const first = state.batch
  state.markDisplayed()
  await state.nextBatch(local)
  const second = state.batch
  state.markDisplayed()
  await state.prefetch(local)
  const reads = readCount()
  assert.equal(state.goToBatch(0), false)
  assert.equal(state.goToBatch(3), false)
  assert.equal(state.goToBatch(1), true)
  assert.equal(state.batch, first)
  state.markDisplayed()
  state.toggle(first[0], true)
  assert.equal((await state.nextBatch(local)).cached, true)
  assert.equal(state.batch, second)
  assert.equal(state.preparedCount, 2)
  assert.equal((await state.nextBatch(local)).changed, true)
  assert.equal(readCount(), reads)
  assert.deepEqual(ids(state.batch), [14, 15])
  assert.equal((await state.nextBatch(local)).changed, false)
  assert.equal(state.latestNumber, 3)
  assert.equal(state.goToBatch(1), true)
  state.toggle(first[0], false)
  assert.equal(state.size, 0)
  assert.equal(state.next(), true)
  assert.equal(state.batch, second)
})

test('同一首歌只计一次，手动隐藏仍计入原批，取消后不误减当前批', async () => {
  const { state } = picker()
  state.includeOriginals = true
  state.markDisplayed()
  const first = state.batch[0]
  state.toggle(first, true)
  state.toggle(first, true)
  state.setManual(new Set([first.id]), new Set())
  state.markDisplayed()
  assert.ok(!ids(state.batch).includes(first.id))
  assert.equal(state.pickedInBatch(1), 1)
  await state.nextBatch(local)
  state.markDisplayed()
  state.toggle(state.batch[0], true)
  const counts = () => [state.pickedInBatch(1), state.pickedInBatch(2)]
  assert.deepEqual(counts(), [1, 1])
  state.toggle(first, false)
  state.toggle(first, false)
  assert.deepEqual(counts(), [0, 1])
  assert.equal(state.selectedResult().originalCount, 1)
  assert.equal(state.selectedResult().addedCount, 1)
})

test('回看时手动排除立即隐藏对应歌曲，清除后恢复已看顺序，保留补选', async () => {
  const { state, readCount } = picker()
  await state.nextBatch(local)
  const reads = readCount()
  state.goToBatch(1)
  state.toggle(state.batch[0], true)
  state.setManual(new Set([10]), new Set([13]))
  assert.deepEqual(ids(state.batch), [11])
  assert.equal(state.pickedInBatch(1), 1)
  state.goToBatch(2)
  assert.equal(state.pickedInBatch(2), 0)
  assert.deepEqual(ids(state.batch), [12])
  state.goToBatch(1)
  state.setManual(new Set(), new Set())
  assert.deepEqual(ids(state.batch), [10, 11])
  state.goToBatch(2)
  assert.deepEqual(ids(state.batch), [12, 13])
  assert.deepEqual(ids(state.selectedResult().songs), [10])
  assert.equal(readCount(), reads)
})

test('修改每批数量、排除条件和重排首批均使旧结果失效', async () => {
  const { state } = picker()
  await state.prefetch(local)
  state.options.limit = 1
  state.refresh()
  assert.equal(state.preparedCount, null)
  await state.prefetch(local)
  assert.equal(state.preparedCount, 1)
  state.setExclusions({ songIds: new Set([11]) })
  assert.equal(state.preparedCount, null)
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch), [12])
  await state.prefetch(local)
  state.refresh(true)
  assert.equal(state.preparedCount, null)
  assert.deepEqual(ids(state.batch), [10])
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch), [12])
})

// A small playlist whose only remaining sources are public follow-up pages.
async function paged(lists = [91], firstPage = [4, 5]) {
  return createDiscovery(await discover({
    source: { id: 90, count: 2 }, delay: 0,
    async api(method, body) {
      if (method === 'related') return { playlists: lists.map(id => ({ id })) }
      if (method !== 'tracks') return { songs: [] }
      if (!body.publicOnly) return { songs: [song(1), song(2)], total: 2 }
      return { songs: firstPage.map(song), total: 43, nextOffset: 40 }
    },
  }))
}

test('回看时后台补查仍基于最新批次，晚到的结果不跳页也不会再推荐已看曲目', async () => {
  const state = await paged()
  state.options.limit = 1
  state.refresh()
  state.markDisplayed()
  await state.nextBatch(local)
  state.markDisplayed()
  const page = Promise.withResolvers()
  const calls = []
  const background = state.prefetch({
    delay: 0, api(_, { offset }) { calls.push(offset); return page.promise },
  })
  await flush()
  assert.deepEqual(calls, [40])
  state.goToBatch(1)
  state.markDisplayed()
  state.queueSettings({ limit: 2 }, { songIds: new Set([4, 6]) })
  state.toggle(state.batch[0], true)
  page.resolve({ songs: [song(5), song(6), song(7), song(8)] })
  await background
  assert.equal(state.preparedCount, 2)
  assert.equal(state.number, 1)
  assert.deepEqual(ids(state.batch), [4])
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch), [5])
  assert.equal(state.settingsPending, true)
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch), [7, 8])
  assert.deepEqual(ids(state.selectedResult().songs), [4])
  assert.deepEqual(calls, [40])
})

test('手动排除与清除不提前应用新条件，只有换批才采用新数量和排除项', async () => {
  const { state } = picker()
  state.markDisplayed()
  state.toggle(state.batch[0], true)
  await state.prefetch(local)
  state.queueSettings({ limit: 1 }, { songIds: new Set([10, 13]) })
  assert.equal(state.preparedCount, null)
  assert.equal(state.settingsPending, true)
  state.setManual(new Set([11]), new Set())
  assert.deepEqual(ids(state.batch), [10, 12])
  state.markDisplayed()
  state.setManual(new Set(), new Set())
  assert.deepEqual(ids(state.batch), [10, 11])
  await state.prefetch(local)
  assert.equal(state.size, 1)
  assert.equal(state.options.limit, 2)
  assert.equal((await state.nextBatch(local)).changed, true)
  assert.deepEqual(ids(state.selectedResult().songs), [10])
  assert.deepEqual(ids(state.batch), [14])
  assert.equal(state.options.limit, 1)
  assert.equal(state.settingsPending, false)
})

test('补查中反复修改条件，取消换批后本批和勾选仍在，重试只提交最后一次设置', async () => {
  const state = await paged()
  const displayed = state.batch
  state.markDisplayed()
  state.toggle(displayed[0], true)
  const page = Promise.withResolvers()
  const background = state.prefetch({ delay: 0, api: () => page.promise })
  await flush()
  state.queueSettings({ limit: 1 }, { songIds: new Set([4, 6]) })
  state.queueSettings({ limit: 2 }, { songIds: new Set([4, 7]) })
  const controller = new AbortController()
  const switching = state.nextBatch({ ...local, signal: controller.signal })
  const rejected = Promise.all([background, switching].map(task =>
    assert.rejects(task, { name: 'AbortError' })))
  controller.abort()
  page.resolve({ songs: [song(9)] })
  await rejected
  assert.equal(state.batch, displayed)
  assert.equal(state.number, 1)
  assert.equal(state.size, 1)
  assert.equal(state.settingsPending, true)
  const result = await state.nextBatch({
    delay: 0, api: async () => ({ songs: [song(6), song(7), song(8)] }),
  })
  assert.equal(result.changed, true)
  assert.deepEqual(ids(state.selectedResult().songs), [4])
  assert.deepEqual(ids(state.batch), [6, 8])
  assert.equal(state.settingsPending, false)
})

test('补查发现合作歌手后换批，预生成前后勾选的两首歌都保留', async () => {
  const state = await paged()
  state.setExclusions({ artistIds: new Set([80]) })
  state.toggle(state.batch[0], true)
  const initial = structuredClone(state.data)
  const calls = []
  await state.prefetch({
    delay: 0,
    async api(method, body) {
      calls.push([method, body])
      const duet = id => ({ ...song(id), artists: [{ id }, { id: 80 }] })
      return { songs: [duet(4), duet(5), song(6)] }
    },
  })
  assert.deepEqual(calls, [['tracks', { id: 91, offset: 40, limit: 80, publicOnly: true }]])
  assert.deepEqual(state.data, initial)
  assert.equal(state.preparedCount, 1)
  assert.equal(state.size, 1)
  state.toggle(state.batch[1], true)
  assert.equal(state.size, 2)
  const result = await state.nextBatch(local)
  assert.equal(result.changed, true)
  assert.deepEqual(ids(state.batch), [6])
  assert.equal(state.size, 2)
  assert.deepEqual(ids(state.selectedResult().songs), [4, 5])
  assert.equal(state.data.continuation, null)
})

test('已选独立于之后的多批筛选、手动排除和回到首批，取消后不自动勾回', async () => {
  const { state } = picker()
  const first = state.batch[0]
  state.toggle(first, true)
  state.queueSettings({ limit: 1 }, { songIds: new Set([10, 12]) })
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch), [13])
  state.toggle(state.batch[0], true)
  state.setManual(new Set(), new Set([13]))
  assert.ok(!ids(state.batch).includes(13))
  state.queueSettings({ limit: 2 }, { albumIds: new Set([10, 13]) })
  await state.nextBatch(local)
  assert.equal(state.number, 3)
  state.includeOriginals = true
  state.refresh(true)
  assert.deepEqual(ids(state.selectedResult().songs), [1, 10, 13])
  state.toggle(first, false)
  state.setManual(new Set(), new Set())
  state.setExclusions(undefined)
  assert.deepEqual(ids(state.selectedResult().songs), [1, 13])
  assert.equal(state.selectedResult().addedCount, 1)
})

test('换批接管后台补查，不重新请求正在读取的公开歌单', async () => {
  const state = await paged([91, 92])
  const page = Promise.withResolvers()
  const calls = []
  const background = state.prefetch({
    delay: 0, api(_, { id }) { calls.push(id); return id === 91 ? page.promise : { songs: [song(7)] } },
  })
  await flush()
  assert.deepEqual(calls, [91])
  const next = state.nextBatch({
    delay: 0, api(_, { id }) { calls.push(id); return { songs: [song(7)] } },
  })
  await flush()
  assert.deepEqual(ids(state.batch), [4, 5])
  assert.equal((await state.nextBatch(local)).busy, true)
  page.resolve({ songs: [song(6)] })
  await Promise.all([background, next])
  assert.deepEqual(calls, [91, 92])
  assert.deepEqual(ids(state.batch).sort(), [6, 7])
})

test('补查期间开启过滤按最新条件预生成，改回后复用同一页重新排序', async () => {
  const state = await paged()
  const page = Promise.withResolvers()
  const task = state.prefetch({ delay: 0, api: () => page.promise })
  await flush()
  state.setExclusions({ songIds: new Set([6]) })
  page.resolve({ songs: [song(6), song(7)] })
  await task
  assert.equal(state.preparedCount, 1)
  state.setExclusions(undefined)
  assert.equal(state.preparedCount, null)
  await state.prefetch(local)
  assert.equal(state.preparedCount, 2)
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch).sort(), [6, 7])
})

test('改变过滤排空已准备的一页时，只补读下一页并缓存符合新条件的结果', async () => {
  const state = await paged()
  const offsets = []
  const read = {
    delay: 0,
    async api(method, { offset, publicOnly }) {
      assert.equal(method, 'tracks')
      assert.equal(publicOnly, true)
      offsets.push(offset)
      return { songs: [song(offset)], nextOffset: offset + 1, total: 43 }
    },
  }
  await state.prefetch(read)
  assert.equal(state.preparedCount, 1)
  state.setExclusions({ songIds: new Set([40]) })
  assert.equal(state.preparedCount, null)
  await state.prefetch(read)
  await state.prefetch(read)
  assert.deepEqual(offsets, [40, 41])
  await state.nextBatch(local)
  assert.deepEqual(ids(state.batch), [41])
})

test('修改过滤后接管预查，即使补查断网也不能退回旧的本地推荐', async () => {
  const state = await paged([91], [4, 5, 7])
  state.options.limit = 2
  state.refresh()
  assert.deepEqual(ids(state.batch), [4, 5])
  state.markDisplayed()
  const page = Promise.withResolvers()
  const background = state.prefetch({ delay: 0, api: () => page.promise })
  await flush()
  state.setExclusions({ songIds: new Set([7]) })
  const switchBatch = state.nextBatch(local)
  page.reject(Object.assign(new Error('断网'), { kind: 'network' }))
  await Promise.all([assert.rejects(background, /断网/), assert.rejects(switchBatch, /断网/)])
  assert.equal(state.preparedCount, null)
  assert.equal(state.number, 1)
  assert.ok(!ids(state.batch).includes(7))
})

for (const mode of ['取消', '限流']) {
  test('后台补查遇到' + mode + '后不提交结果，再试仍从同一页开始', async () => {
    const state = await paged()
    const initial = structuredClone(state.data)
    const controller = new AbortController()
    const page = Promise.withResolvers()
    let active
    const task = state.prefetch({
      delay: 0, signal: controller.signal,
      api(_, body, signal) { active = signal; return page.promise },
    })
    await flush()
    const rejected = assert.rejects(task, mode === '取消' ? { name: 'AbortError' } : { status: 429 })
    if (mode === '取消') {
      controller.abort()
      assert.ok(active.aborted)
      page.resolve({ songs: [song(999)] })
    } else page.reject(Object.assign(new Error('限流'), { status: 429 }))
    await rejected
    assert.equal(state.preparedCount, null)
    assert.deepEqual(state.data, initial)
    await state.nextBatch({
      delay: 0, api(_, { offset }) { assert.equal(offset, 40); return { songs: [song(7)] } },
    })
    assert.deepEqual(ids(state.batch), [7])
  })
}
