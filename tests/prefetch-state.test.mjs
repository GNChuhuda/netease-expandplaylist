import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { createDiscovery } from '../web/discovery.mjs'

const song = id => ({ id, name: '歌曲' + id, albumId: id, artists: [{ id, name: '歌手' + id }] })
const ids = rows => rows.map(s => s.id).sort((a, b) => a - b)
const cached = { delay: 0, api: assert.fail }

function picker(first = [song(10), song(11)]) {
  return createDiscovery({
    originals: [1, 2, 3].map(song),
    checked: new Set([1]), seedCount: 1, continuation: null,
    evidence: first.length ? [{ kind: 'similar', seedId: 1, sourceId: 1, songs: first }] : [],
  })
}

test('预查只读未查的相似歌曲，不打乱首批，勾选和过滤可用，换批时复用全部结果', async () => {
  const state = picker()
  const calls = []
  const response = Promise.withResolvers()
  const scan = state.prefetch({
    delay: 0,
    async api(method, body) {
      calls.push([method, body])
      return body.id === 2 ? response.promise : { songs: [song(30)] }
    },
  })
  await flush()
  assert.equal(state.loading, false)
  state.toggle(state.batch[0], true)
  state.setExclusions({ songIds: new Set([11, 21]) })
  const first = state.batch
  assert.deepEqual(ids(first), [10])
  response.resolve({ songs: [song(20), song(21)] })
  await scan
  assert.deepEqual(calls, [['similar', { id: 2 }], ['similar', { id: 3 }]])
  assert.equal(state.data.seedCount, 3)
  assert.equal(state.data.evidence.length, 1)
  assert.equal(state.batch, first)
  assert.deepEqual(ids(state.refresh()), [10])
  assert.equal(state.number, 1)
  assert.equal((await state.nextBatch(cached)).changed, true)
  assert.deepEqual(ids(state.batch), [20, 30])
  assert.deepEqual(ids(state.selectedResult().songs), [10])
})

test('换批接管预查中的请求，补全合作歌手后仅筛选新推荐，保留勾选', async () => {
  const state = picker()
  const calls = []
  const first = state.batch
  const active = Promise.withResolvers()
  const last = Promise.withResolvers()
  const scan = state.prefetch({
    delay: 0,
    api(_, { id }) { calls.push(['后台', id]); return active.promise },
  })
  await flush()
  state.toggle(first[0], true)
  state.setExclusions({ artistIds: new Set([90]) })
  const next = state.nextBatch({
    delay: 0,
    api(_, { id }) { calls.push(['前台', id]); return last.promise },
  })
  const conflict = song(10)
  conflict.artists.push({ id: 90 })
  active.resolve({ songs: [conflict, song(20)] })
  await flush()
  assert.deepEqual(calls, [['后台', 2], ['前台', 3]])
  assert.equal(state.loading, true)
  assert.deepEqual(ids(state.batch), ids(first))
  assert.deepEqual(ids(state.selectedResult().songs), [10])
  last.resolve({ songs: [song(30)] })
  const [, result] = await Promise.all([scan, next])
  assert.equal(result.changed, true)
  assert.equal(state.size, 1)
  assert.deepEqual(ids(state.selectedResult().songs), [10])
  assert.equal(state.number, 2)
  assert.deepEqual(ids(state.batch), [20, 30])
})

for (const mode of ['暂停后台', '取消换批', '限流']) {
  test(mode + '后保留首批与预查进度，续查不重复已成功的请求', async () => {
    const state = picker()
    const calls = []
    const background = new AbortController()
    const foreground = new AbortController()
    const pending = Promise.withResolvers()
    let inFlight
    const scan = state.prefetch({
      delay: 0, signal: background.signal,
      async api(_, { id }, signal) {
        calls.push(id)
        if (id === 2) return { songs: [song(20)] }
        inFlight = signal
        return pending.promise
      },
    })
    await flush()
    assert.deepEqual(calls, [2, 3])
    const stopped = assert.rejects(scan, mode === '限流' ? { status: 429 } : { name: 'AbortError' })
    if (mode === '限流') pending.reject(Object.assign(new Error('请稍后重试'), { status: 429 }))
    else {
      let cancelled
      if (mode === '取消换批') {
        const next = state.nextBatch({ ...cached, signal: foreground.signal })
        cancelled = assert.rejects(next, { name: 'AbortError' })
        await flush()
        foreground.abort()
      } else background.abort()
      assert.equal(inFlight.aborted, true)
      pending.resolve({ songs: [song(999)] }) // Simulate a transport that ignores abort.
      await cancelled
    }
    await stopped
    assert.deepEqual(ids(state.batch), [10, 11])
    assert.equal(state.data.seedCount, 2)
    assert.equal(state.loading, false)
    await state.nextBatch({
      delay: 0,
      async api(_, { id }) { calls.push(id); return { songs: [song(30)] } },
    })
    assert.deepEqual(calls, [2, 3, 3])
    assert.deepEqual(ids(state.batch), [20, 30])
  })
}

test('首批为空且没有辅助来源，预查完成后仍能换批显示缓存的相似歌曲', async () => {
  const state = picker([])
  await state.prefetch({ delay: 0, api: async (_, { id }) => ({ songs: id === 2 ? [song(20)] : [] }) })
  assert.equal(state.needsScan, false)
  assert.equal(state.canExplore, true)
  assert.deepEqual(state.batch, [])
  assert.equal((await state.nextBatch(cached)).changed, true)
  assert.deepEqual(ids(state.batch), [20])
})
