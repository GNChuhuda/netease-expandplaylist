import test from 'node:test'
import assert from 'node:assert/strict'
import { readFusion, combineFusion, fusionInputs } from '../web/fusion.mjs'

const song = id => ({ id, name: '歌' + id })
const list = (id, ids, unavailableIds = []) => ({
  source: { id, name: '歌单' + id, count: ids.length + unavailableIds.length },
  originals: ids.map(song), unavailableCount: unavailableIds.length, unavailableIds,
})
const ids = songs => songs.map(s => Number(s.id))

test('按选择顺序分页读取，进度按来源区分，不向接口附加其他歌单、账号或融合参数', async () => {
  const controller = new AbortController()
  const sources = [{ id: 23, name: '第一张', count: 503 }, { id: 9, count: 1 }, { id: 71, count: 2 }]
  const calls = []
  const progress = []
  const result = await readFusion({
    sources, signal: controller.signal, delay: 0, onProgress: p => progress.push(p),
    async api(method, body, signal) {
      assert.equal(method, 'tracks')
      assert.equal(signal, controller.signal)
      calls.push(body)
      if (body.id !== 23) return { songs: [song(body.id)], total: 1 }
      if (!body.offset) return {
        songs: Array.from({ length: 499 }, (_, i) => song(i + 1)),
        unavailableIds: ['500'], nextOffset: 500, total: 503,
      }
      return { songs: [song(501), song(503)], unavailableIds: [502], nextOffset: 503, total: 503 }
    },
  })
  assert.deepEqual(calls, [
    { id: 23, offset: 0, limit: 500 }, { id: 23, offset: 500, limit: 500 },
    { id: 9, offset: 0, limit: 500 }, { id: 71, offset: 0, limit: 500 },
  ])
  assert.deepEqual(result.lists.map(row => row.source), sources)
  assert.equal(result.unavailableCount, 2)
  assert.deepEqual(result.lists[0].unavailableIds, [500, 502])
  assert.equal(result.lists[0].originals.length, 501)
  assert.deepEqual(progress.map(p => [p.sourceIndex, p.done]), [
    [0, 0], [0, 500], [0, 503], [1, 0], [1, 1], [2, 0], [2, 1],
  ])
  assert.ok(progress.every(p => p.sourceCount === 3 && p.stage === 'tracks'))
})

test('至少两张不同的歌单，输入无效时不读取账号信息', async () => {
  for (const selection of [[], [1], [1, '01'], [1, 0], [1, true], [1, '1.5'], [1, 2 ** 53]]) {
    const sources = selection.map(id => ({ id }))
    await assert.rejects(readFusion({ sources, api: assert.fail }), /歌单/)
  }
  assert.throws(() => combineFusion([list(1, [2]), list('1', [3])], 'union'), /重复/)
})

test('取消、缺页、空歌单或登录失效时不返回部分结果，不继续读取后续歌单', async () => {
  const sources = [12, 34, 56].map(id => ({ id, count: 1 }))
  const controller = new AbortController()
  const calls = []
  await assert.rejects(readFusion({
    sources, signal: controller.signal, delay: 2000,
    async api(method, { id }) {
      calls.push(id)
      setTimeout(() => controller.abort(), 1)
      return { songs: [song(id)] }
    },
  }), { name: 'AbortError' })
  assert.deepEqual(calls, [12])
  await assert.rejects(readFusion({ sources, signal: controller.signal, api: assert.fail }), { name: 'AbortError' })
  for (const [response, error] of [
    [{ songs: [], total: 0 }, /没有可用/],
    [{ songs: [], total: 3 }, /完整/],
    [{ songs: [song(2)], total: 1, nextOffset: 4 }, /完整/],
    [{ songs: [song(null)] }, /不完整/],
    [null, { status: 401 }],
  ]) {
    const seen = []
    await assert.rejects(readFusion({
      sources, delay: 0,
      async api(method, { id }) {
        seen.push(id)
        if (id === 12) return { songs: [song(id)] }
        if (!response) throw Object.assign(new Error('登录失效'), { status: 401 })
        return response
      },
    }), error)
    assert.deepEqual(seen, [12, 34])
  }
})

test('三张歌单的并、交、差集只按 ID 计算，保留首个版本、伴奏和首张歌单顺序', () => {
  const a = list(1, [7, 2, '3', 4, 2, 6, 5])
  a.originals[0].name = '同名 (伴奏)'
  const b = list(2, [8, 3, 6, 2, 4])
  b.originals[0].name = a.originals[0].name
  const c = list(3, [4, 9, '2', 5, 4])
  const lists = [a, b, c]
  const snapshot = structuredClone(lists)
  const union = combineFusion(lists, 'union')
  assert.deepEqual(ids(union), [7, 2, 3, 4, 6, 5, 8, 9])
  assert.deepEqual(union[2], a.originals[2])
  assert.deepEqual(ids(combineFusion(lists, 'intersection')), [2, 4])
  assert.deepEqual(ids(combineFusion(lists, 'difference')), [7])
  assert.deepEqual(ids(combineFusion([c, b, a], 'difference')), [9])
  assert.deepEqual(combineFusion([a, list(99, [100])], 'intersection'), [])
  assert.deepEqual(combineFusion([a, list(99, ids(a.originals))], 'difference'), [])
  assert.deepEqual(lists, snapshot)
})

test('缺失详情但编号已知仍计入集合，缺少排除编号则拒绝差集', () => {
  const a = list(1, [9, 10, 11, 12], [13])
  const b = list(2, [11, 13], ['9', 12])
  const c = list(3, [9, 13, 14], [11])
  assert.deepEqual(ids(combineFusion([a, b, c], 'intersection')), [9, 11, 13])
  assert.deepEqual(ids(combineFusion([a, b, c], 'difference')), [10])
  b.unavailableCount++
  assert.throws(() => combineFusion([a, b, c], 'difference'), /无法计算差集/)
  assert.deepEqual(ids(combineFusion([b, a, c], 'difference')), [])
  assert.throws(() => combineFusion([a, { ...b, originals: [] }], 'union'), /缺少/)
  assert.throws(() => combineFusion([a, { ...b, unavailableIds: [false] }], 'difference'), /无效/)
})

test('混合推荐交错使用各来源，跳过重复并分摊共享原曲的权重', () => {
  const lists = [list('11', [1, 2, 3, 3], [7]), list(12, [1, 4], ['7', 8]), list(13, [5, 6])]
  const initial = structuredClone(lists)
  const data = fusionInputs(lists, 'mix')
  assert.deepEqual(ids(data.originals), [1, 4, 5, 2, 6, 3])
  assert.deepEqual(data.sourceIds, [11, 12, 13])
  assert.deepEqual(data.sourceWeights, [1, 1, 1])
  assert.deepEqual(data.originals.map(s => s.fusionSources), [[0, 1], [1], [2], [0], [2], [0]])
  assert.deepEqual(data.unavailableIds, [7, 8])
  assert.equal(data.unavailableCount, 3)
  assert.equal(data.seedWeights.size, 6)
  assert.ok(Math.abs(data.seedWeights.get(1) - (2 / 3 + 1)) < 1e-12)
  assert.equal(data.seedWeights.get(2), 2 / 3)
  assert.equal(data.seedWeights.get(6), 1)
  assert.deepEqual(combineFusion(lists, 'mix'), data.originals)
  assert.deepEqual(lists, initial)
})

test('加权推荐的前缀按权重交错，耗尽后补齐，短歌单与长歌单按分配比例贡献', () => {
  const a = list(11, Array.from({ length: 14 }, (_, i) => i + 1))
  const b = list(22, Array.from({ length: 10 }, (_, i) => i + 101))
  const lists = [a, b]
  const weights = [70, 30]
  const data = fusionInputs(lists, 'weighted', weights)
  assert.deepEqual(data.sourceWeights, weights)
  weights[0] = 0
  assert.deepEqual(data.sourceWeights, [70, 30])
  assert.deepEqual(data.originals, combineFusion(lists, 'weighted', [7, 3]))
  const order = ids(data.originals)
  assert.equal(order.slice(0, 10).filter(id => id <= 14).length, 7)
  assert.equal(order.slice(0, 20).filter(id => id <= 14).length, 14)
  assert.deepEqual(order.filter(id => id <= 14), ids(a.originals))
  assert.deepEqual(order.filter(id => id > 14), ids(b.originals))
  const mass = row => ids(row.originals).reduce((total, id) => total + data.seedWeights.get(id), 0)
  assert.ok(Math.abs(mass(a) / 24 - 0.7) < 1e-12)
  assert.ok(Math.abs(mass(b) / 24 - 0.3) < 1e-12)
})

test('拒绝未知运算和不完整、非正数或非数值的来源权重', () => {
  const lists = [list(1, [1]), list(2, [2])]
  assert.throws(() => combineFusion(lists, 'invalid'), /融合方式/)
  assert.throws(() => fusionInputs(lists, 'union'), /推荐/)
  for (const weights of [null, [1], [1, 2, 3], [0, 1], [1, -2], [1, NaN], [1, Infinity], ['70', 30]]) {
    assert.throws(() => combineFusion(lists, 'weighted', weights), /权重/)
  }
})
