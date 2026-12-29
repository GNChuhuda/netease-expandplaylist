import test from 'node:test'
import assert from 'node:assert/strict'
import { assessDiscovery, collectEvidence, createDiscovery, discover } from '../web/discovery.mjs'

const song = (id, artist = id, albumId = id) => ({
  id, name: '曲目' + id, albumId, artists: [{ id: artist, name: '歌手' + artist }],
})
const ids = songs => songs.map(s => s.id)
const source = { id: 90, count: 3 }
const originals = [song(1), song(2)]
const collect = api => collectEvidence({ originals, sourceId: source.id, delay: 0, api })

test('原曲只读一次，相似歌单排除自身且仅查公开曲目，多来源共用同一候选', async () => {
  const calls = []
  const data = await discover({
    source, delay: 0,
    async api(method, body) {
      calls.push([method, body])
      if (method === 'tracks' && !body.publicOnly)
        return { songs: originals, total: 3, nextOffset: 3, unavailableIds: [3] }
      if (method === 'similar') return { songs: [song(4), song(4), song(3, 1)] }
      if (method === 'related') return { playlists: [{ id: '90' }, { id: 91 }, { id: '91' }] }
      if (method === 'tracks') return { songs: [song(1), song(4), song(5)] }
      if (method === 'popular') return { songs: body.id === 4 ? [song(6, 4)] : [] }
    },
  })
  const queries = action => calls.filter(([method]) => method === action).map(([, body]) => body)
  assert.deepEqual(queries('tracks'), [
    { id: 90, offset: 0, limit: 500 },
    { id: 91, offset: 0, limit: 40, publicOnly: true },
  ])
  assert.deepEqual(ids(queries('popular')).sort(), [1, 2, 4])
  assert.equal(data.failed, 0)
  assert.deepEqual(data.unavailableIds, [3])
  assert.deepEqual(ids(createDiscovery(data).batch).sort(), [4, 5, 6])
})

test('部分来源缺失时保留已取到的候选，权限、限流及断网立即停止', async () => {
  const partial = await collect(async method => {
    if (method === 'similar') return { songs: [song(4)] }
    if (method === 'related') return { playlists: [{ id: 91 }] }
    if (method === 'tracks') throw Object.assign(new Error(), { status: 404 })
    return { songs: [] }
  })
  assert.equal(partial.failed, 1)
  assert.ok(partial.evidence.length)
  await assert.rejects(collect(async () => ({})), /推荐来源暂时不可用/)
  for (const status of [401, 403, 409, 429, undefined]) {
    const error = Object.assign(new Error(), status ? { status } : { kind: 'network' })
    let calls = 0
    await assert.rejects(collect(async () => { calls++; throw error }), e => e === error)
    assert.equal(calls, 1)
  }
})

test('相似歌曲持续不可用时保留其他来源，不反复请求失败的接口', async () => {
  let errors = 0
  const result = await collectEvidence({
    sourceId: source.id, originals: [1, 2, 3, 4, 5].map(id => song(id)), delay: 0,
    async api(method) {
      if (method === 'similar') { errors++; throw new Error('不可用') }
      if (method === 'related') return { playlists: [] }
      return { songs: [song(85)] }
    },
  })
  assert.equal(errors, 3)
  assert.equal(result.failed, 3)
  assert.ok(result.evidence.some(row => row.kind === 'popular'))
})

test('取消时中断正在进行的请求，后续来源不会再被查询', async () => {
  const controller = new AbortController()
  let requestSignal
  let calls = 0
  await assert.rejects(collectEvidence({
    originals, delay: 0, signal: controller.signal,
    async api(method, body, signal) {
      calls++
      requestSignal = signal
      controller.abort()
      return { songs: [song(4)] }
    },
  }), { name: 'AbortError' })
  assert.equal(calls, 1)
  assert.equal(requestSignal.aborted, true)
})

test('跨批勾选去重，候选耗尽后保留末批，可选是否将原曲合入预览', () => {
  const selection = createDiscovery({
    originals, unavailableCount: 1,
    evidence: [{ kind: 'similar', sourceId: 1, seedId: 1, songs: [song(4), song(5), song(6)] }],
  })
  selection.options.limit = 2
  const first = selection.refresh()
  selection.toggle(first[0], true)
  assert.equal(selection.next(), true)
  const last = selection.batch[0]
  assert.ok(!ids(first).includes(last.id))
  selection.toggle(last, true)
  assert.equal(selection.next(), false)
  assert.deepEqual(ids(selection.batch), [last.id])
  selection.refresh(true)
  selection.toggle(first[0], true)
  const picked = [first[0].id, last.id]
  assert.deepEqual(ids(selection.selectedResult().songs), picked)
  assert.equal(selection.selectedResult().unavailableCount, 0)
  selection.includeOriginals = true
  const preview = selection.selectedResult()
  assert.deepEqual(ids(preview.songs), [1, 2, ...picked])
  assert.deepEqual([preview.originalCount, preview.addedCount, preview.unavailableCount], [2, 2, 1])
  selection.toggle(last, false)
  assert.equal(selection.size, 1)
  assert.equal(preview.songs.length, 4)
})

test('本批改小每批数量后换批不重复曾显示过的歌，只有回到首批会重置进度', () => {
  const state = createDiscovery({ originals, evidence: [
    { kind: 'similar', seedId: 1, sourceId: 1, songs: Array.from({ length: 45 }, (_, i) => song(10 + i)) },
  ] })
  const displayed = ids(state.batch)
  state.markDisplayed()
  state.options.limit = 10
  state.refresh()
  assert.equal(state.next(), true)
  assert.ok(ids(state.batch).every(id => !displayed.includes(id)))
  assert.deepEqual(ids(state.refresh(true)), displayed.slice(0, 10))
})

test('开启合作歌手过滤只改变推荐，已选保持顺序直到主动取消', () => {
  const selection = createDiscovery({ originals, evidence: [
    { kind: 'similar', seedId: 1, sourceId: 1, songs: [song(40), song(90)] },
    { kind: 'related', seedId: 1, sourceId: 91, songs: [song(40, 18)] },
  ] })
  for (const track of selection.batch) selection.toggle(track, true)
  const before = selection.selectedResult().songs
  assert.equal(before.length, 2)
  selection.setExclusions({ artistIds: new Set([18]) })
  assert.deepEqual(selection.selectedResult().songs, before)
  assert.deepEqual(ids(selection.batch), [90])
  selection.toggle(song(40), true)
  assert.deepEqual(selection.selectedResult().songs, before)
  selection.toggle(song(40), false)
  assert.deepEqual(ids(selection.selectedResult().songs), [90])
  selection.setExclusions(undefined)
  assert.equal(selection.batch.length, 2)
  assert.deepEqual(ids(selection.selectedResult().songs), [90])
})

test('评估只用训练子集查询，不复用完整歌单的候选或留出专辑的种子', async () => {
  const calls = []
  const report = await assessDiscovery({
    source, delay: 0,
    data: {
      originals: [...originals, song(3, 1), song(4), song(5, 50, 3)],
      evidence: [{ kind: 'similar', seedId: 1, sourceId: 1, songs: [song(5, 50, 3)] }],
    },
    async api(method, body) {
      calls.push([method, body.id])
      if (method === 'similar') return { songs: [song(3, 1)] }
      return method === 'related' ? { playlists: [{ id: source.id }] } : { songs: [] }
    },
  })
  assert.ok(calls.every(([method, id]) =>
    ['similar', 'related', 'popular'].includes(method) && [1, 2, 4].includes(id)))
  assert.equal(report.trainCount, 3)
  assert.equal(report.heldOutCount, 2)
  assert.equal(report.model.hits, 1)
  assert.equal(report.baseline.hits, 1)
})

// The first 40 slots include unavailable songs. Follow the cursor, not the
// number of returned songs, when continuing each public playlist.
async function pagedDiscovery(first, listIds = [91]) {
  const data = await discover({
    source, delay: 0,
    async api(method, body) {
      if (method === 'tracks' && !body.publicOnly) return { songs: originals, total: 2 }
      if (method === 'related') return { playlists: listIds.map(id => ({ id })) }
      if (method === 'tracks') return { songs: first, total: 43, nextOffset: 40 }
      return { songs: [] }
    },
  })
  return createDiscovery(data)
}

test('两首原曲都已查完时先用本地候选，续查跳过重复歌曲和同歌手的现场版并保留勾选', async () => {
  const state = await pagedDiscovery([song(4), song(5), song(6), song(7)])
  state.options.limit = 2
  const first = state.refresh()
  state.toggle(first[0], true)
  const calls = []
  const options = {
    delay: 0,
    async api(method, body) {
      calls.push([method, body])
      return { songs: [song(4), { ...song(8, 5), name: '曲目5 (Live)' }, song(9)], total: 43, nextOffset: 43 }
    },
  }
  assert.equal((await state.nextBatch(options)).changed, true)
  assert.equal(calls.length, 0)
  assert.deepEqual([...ids(first), ...ids(state.batch)].sort(), [4, 5, 6, 7])
  const pick = state.batch[0]
  state.toggle(pick, true)
  assert.equal((await state.nextBatch(options)).changed, true)
  assert.deepEqual(ids(state.batch), [9])
  assert.equal(state.number, 3)
  assert.deepEqual(ids(state.selectedResult().songs), [first[0].id, pick.id])
  assert.equal((await state.nextBatch(options)).changed, false)
  assert.deepEqual(ids(state.batch), [9])
  assert.deepEqual(calls, [['tracks', { id: 91, offset: 40, limit: 80, publicOnly: true }]])
})

test('首次换批即使本地歌曲充足也会查完所有可读原曲，同名异 ID 都查，空结果也计入进度', async () => {
  const tracks = Array.from({ length: 125 }, (_, i) => song(i + 1))
  tracks[124] = { ...song(125, 1), name: tracks[0].name }
  const requested = []
  let libraryReads = 0
  const api = async (method, body) => {
    if (method === 'tracks' && !body.publicOnly) {
      libraryReads++
      return { songs: [...tracks, tracks[3]], unavailableIds: [126], total: 127, nextOffset: 127 }
    }
    if (method === 'similar') {
      requested.push(body.id)
      return { songs: body.id === 125 ? [] :
        Array.from({ length: 8 }, (_, i) => song(1000 + 10 * body.id + i)) }
    }
    return method === 'related' ? { playlists: [] } : { songs: [] }
  }
  const options = { api, delay: 0 }
  const state = createDiscovery(await discover({ ...options, source: { ...source, count: 127 } }))
  assert.equal(state.data.seedCount, 12)
  assert.equal(requested.length, 12)
  assert.equal(state.batch.length, 30)
  const displayed = new Set(ids(state.batch))
  const picked = state.batch[0]
  state.toggle(picked, true)
  for (let i = 0; i < 2; i++) {
    assert.equal((await state.nextBatch(options)).changed, true)
    assert.equal(state.data.seedCount, tracks.length)
    assert.deepEqual([...requested].sort((a, b) => a - b), ids(tracks))
    assert.equal(state.batch.length, 30)
    for (const id of ids(state.batch)) {
      assert.ok(!displayed.has(id))
      displayed.add(id)
    }
    assert.deepEqual(ids(state.selectedResult().songs), [picked.id])
  }
  state.refresh(true)
  await state.nextBatch(options)
  assert.equal(requested.length, tracks.length)
  assert.equal(libraryReads, 1)
})

test('首次获取相似曲连续失败后，换批会补查失败和被跳过的原曲', async () => {
  const tracks = [1, 2, 3, 4, 5].map(id => song(id))
  const requests = []
  let initial = true
  const api = async (method, body) => {
    if (method === 'tracks') return { songs: tracks, total: tracks.length }
    if (method === 'similar') {
      requests.push(body.id)
      if (initial) throw new Error('暂不可读')
      return { songs: [song(200 + body.id)] }
    }
    if (method === 'related') return { playlists: [] }
    return { songs: [song(500 + body.id)] }
  }
  const options = { api, delay: 0 }
  const state = createDiscovery(await discover({ ...options, source: { ...source, count: tracks.length } }))
  assert.equal(requests.length, 3)
  assert.equal(state.data.seedCount, 0)
  initial = false
  assert.equal((await state.nextBatch(options)).changed, true)
  assert.deepEqual(requests.slice(3).sort(), ids(tracks))
  assert.equal(state.data.seedCount, tracks.length)
  await state.nextBatch(options)
  assert.equal(requests.length, 3 + tracks.length)
})

test('全量查询取消、断网、限流或响应缺失不展示半批，重试仅查询未成功的歌曲', async () => {
  for (const reason of ['abort', 'offline', 'limited', 'invalid']) {
    const tracks = Array.from({ length: 20 }, (_, i) => song(i + 1))
    const controller = new AbortController()
    const completed = new Set()
    const requests = []
    const api = async (method, body) => {
      if (method === 'tracks') return { songs: tracks, total: tracks.length }
      if (method === 'related') return { playlists: [] }
      if (method !== 'similar') return { songs: [] }
      requests.push(body.id)
      if (requests.length === 15) {
        if (reason === 'offline') throw Object.assign(new Error('断网'), { kind: 'network' })
        if (reason === 'limited') throw Object.assign(new Error('限流'), { status: 429 })
        if (reason === 'abort') controller.abort()
        return reason === 'abort' ? { songs: [song(888)] } : { songs: null }
      }
      completed.add(body.id)
      return { songs: Array.from({ length: 6 }, (_, i) => song(1000 + body.id * 10 + i)) }
    }
    const options = { api, delay: 0 }
    const state = createDiscovery(await discover({ ...options, source: { ...source, count: tracks.length } }))
    const first = ids(state.batch)
    state.toggle(state.batch[0], true)
    state.markDisplayed()
    const pending = state.nextBatch({ ...options, signal: controller.signal })
    assert.equal(state.loading, true)
    assert.equal((await state.nextBatch(options)).busy, true)
    await assert.rejects(pending, reason === 'abort' ? { name: 'AbortError' } : Error)
    assert.equal(state.loading, false)
    assert.equal(state.number, 1)
    assert.equal(state.hasPrevious, false)
    assert.deepEqual(ids(state.batch), first)
    assert.deepEqual(ids(state.selectedResult().songs), [first[0]])
    assert.equal(state.data.seedCount, completed.size)
    assert.ok(completed.size >= 14 && completed.size < tracks.length)
    const remaining = ids(tracks).filter(id => !completed.has(id))
    const cursor = requests.length
    assert.equal((await state.nextBatch(options)).changed, true)
    assert.deepEqual(requests.slice(cursor).sort((a, b) => a - b), remaining)
    assert.equal(state.data.seedCount, tracks.length)
    assert.equal(state.number, 2)
    assert.ok(ids(state.batch).every(id => id !== 888 && !first.includes(id)))
    assert.deepEqual(ids(state.selectedResult().songs), [first[0]])
  }
})

test('全量查询之后仍限制辅助来源的每轮请求量和连续补充轮数', async () => {
  const tracks = Array.from({ length: 12 }, (_, i) => song(i + 1))
  const calls = []
  const api = async (method, body) => {
    calls.push([method, body])
    if (method === 'similar') return { songs: [song(1000 + body.id)] }
    if (method === 'related') return { playlists: Array.from({ length: 10 }, (_, i) => ({ id: 90 + i })) }
    if (method === 'tracks' && !body.publicOnly) return { songs: tracks, total: tracks.length }
    if (method === 'tracks') return {
      total: 500, nextOffset: body.offset + body.limit, songs: [song(body.id * 100 + body.offset)],
    }
    return { songs: [] }
  }
  const state = createDiscovery(await discover({ source: { ...source, count: tracks.length }, api, delay: 0 }))
  const queries = method => calls.filter(([name]) => name === method).map(([, body]) => body)
  assert.equal(calls.length, 1 + 23)
  assert.equal(state.data.seedCount, 12)
  for (let i = 0; i < 8; i++) {
    const before = calls.length
    assert.equal((await state.nextBatch({ api, delay: 0 })).changed, true)
    assert.ok(calls.length - before <= 10)
    assert.equal(state.data.seedCount, tracks.length)
  }
  const finished = calls.length
  assert.equal((await state.nextBatch({ api, delay: 0 })).changed, false)
  assert.equal(calls.length, finished)
  assert.equal(queries('similar').length, tracks.length)
  for (const method of ['similar', 'related', 'popular']) {
    const keys = ids(queries(method))
    assert.equal(new Set(keys).size, keys.length)
  }
  const [original, ...pages] = queries('tracks')
  assert.equal(original.id, source.id)
  assert.ok(pages.every(p => p.publicOnly && p.id !== source.id && p.offset + p.limit <= 200))
  assert.equal(new Set(pages.map(p => p.id + '/' + p.offset)).size, pages.length)
  assert.deepEqual(pages.slice(0, 9).map(p => [p.id, p.offset]), [
    [91, 0], [92, 0], [93, 0], [91, 40], [92, 40], [93, 40], [94, 0], [95, 0], [96, 0],
  ])
})

test('首批全部命中过滤时仍可补充，跳过不可用的来源并报告失败数', async () => {
  const state = await pagedDiscovery([song(4)], [91, 92])
  state.setExclusions({ songIds: new Set([4, 5]) })
  assert.deepEqual(state.batch, [])
  const result = await state.nextBatch({
    delay: 0,
    async api(method, body) {
      if (body.id === 91) throw Object.assign(new Error('不可用'), { status: 404 })
      return { songs: [song(5), song(6)] }
    },
  })
  assert.equal(result.changed, true)
  assert.equal(result.failed, 1)
  assert.equal(state.number, 1)
  assert.deepEqual(ids(state.batch), [6])
})

test('补查发现被排除的合作歌手但没有新歌时，保留本批和已选', async () => {
  const state = await pagedDiscovery([song(4), song(5)])
  state.setExclusions({ artistIds: new Set([18]) })
  for (const s of state.batch) state.toggle(s, true)
  const conflict = song(4)
  conflict.artists.push({ id: 18, name: '合作歌手' })
  const result = await state.nextBatch({ delay: 0, api: async () => ({ songs: [conflict] }) })
  assert.equal(result.changed, false)
  assert.deepEqual(ids(state.batch), [4, 5])
  assert.deepEqual(ids(state.selectedResult().songs), [4, 5])
  state.refresh(true)
  assert.deepEqual(ids(state.batch), [5])
  assert.deepEqual(ids(state.selectedResult().songs), [4, 5])
})

test('补充中遇到取消、限流或断网时不提交半轮结果，重试仍从原位置开始', async () => {
  for (const failure of ['abort', 'limit', 'network']) {
    const state = await pagedDiscovery([song(4)], [91, 92])
    state.toggle(state.batch[0], true)
    const initial = structuredClone(state.data)
    const controller = new AbortController()
    const error = Object.assign(new Error(failure), failure === 'limit' ? { status: 429 } : { kind: 'network' })
    const requested = []
    const api = async (method, body) => {
      requested.push([body.id, body.offset])
      if (requested.length === 2) {
        if (failure === 'abort') controller.abort()
        else throw error
      }
      return { songs: [song(100 + requested.length)] }
    }
    const pending = state.nextBatch({ api, delay: 0, signal: controller.signal })
    assert.equal(state.loading, true)
    assert.equal((await state.nextBatch({ api, delay: 0 })).busy, true)
    await assert.rejects(pending, e => failure === 'abort' ? e.name === 'AbortError' : e === error)
    assert.equal(state.loading, false)
    assert.equal(state.number, 1)
    assert.deepEqual(state.data, initial)
    assert.deepEqual(ids(state.batch), [4])
    assert.deepEqual(ids(state.selectedResult().songs), [4])
    assert.equal((await state.nextBatch({ api, delay: 0 })).changed, true)
    assert.deepEqual(requested, [[91, 40], [92, 40], [91, 40], [92, 40]])
    assert.deepEqual(ids(state.batch), [103, 104])
  }
})

test('限流或断网时先显示本地剩余歌曲，账号失效不得降级', async () => {
  for (const failure of [{ status: 429 }, { kind: 'network' }, { status: 401 }, { status: 403 }, { status: 409 }]) {
    const state = await pagedDiscovery([song(4), song(5), song(6)])
    state.options.limit = 2
    const first = state.refresh()
    const initial = structuredClone(state.data)
    const error = Object.assign(new Error('请求中断'), failure)
    const pending = state.nextBatch({ delay: 0, api: async () => { throw error } })
    if ([401, 403, 409].includes(error.status)) {
      await assert.rejects(pending, e => e === error)
      assert.deepEqual(ids(state.batch), ids(first))
    } else {
      const result = await pending
      assert.equal(result.changed, true)
      assert.equal(result.failed, 1)
      assert.deepEqual([...ids(first), ...ids(state.batch)].sort(), [4, 5, 6])
    }
    assert.deepEqual(state.data, initial)
    assert.equal(state.loading, false)
  }
})
