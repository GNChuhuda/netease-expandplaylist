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

test('勾选后开启过滤，其他来源补全的合作歌手也能移除命中的已选曲', () => {
  const selection = createDiscovery({ originals, evidence: [
    { kind: 'similar', seedId: 1, sourceId: 1, songs: [song(40), song(90)] },
    { kind: 'related', seedId: 1, sourceId: 91, songs: [song(40, 18)] },
  ] })
  for (const track of selection.batch) selection.toggle(track, true)
  assert.equal(selection.setExclusions({ artistIds: new Set([18]) }), 1)
  assert.deepEqual(ids(selection.selectedResult().songs), [90])
  assert.deepEqual(ids(selection.batch), [90])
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
