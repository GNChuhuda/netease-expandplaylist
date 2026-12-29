import test from 'node:test'
import assert from 'node:assert/strict'
import { createFilterState } from '../web/filter-state.mjs'

const records = fields => ({ songIds: [], artistIds: [], albumIds: [], partial: false, ...fields })
const listening = () => records({ songIds: [1, 2, 1], artistIds: [9], partial: true })

test('显式开启才读取，听歌与歌手共用一次请求，最后一项关闭时释放', async () => {
  const state = createFilterState()
  const calls = []
  const api = async (method, data, signal) => {
    calls.push([method, data])
    assert.equal(signal.aborted, false)
    return listening()
  }
  for (const key of ['heard', 'artists', 'likes', 'albums']) {
    assert.equal(state.active(key), false)
    assert.equal(state.coverage(key), null)
    await state.change(key, false, { api })
  }
  await assert.rejects(state.change('bad', true, { api }))
  await assert.rejects(state.change('heard', 'true', { api }))
  assert.deepEqual(calls, [])
  await state.change('heard', true, { api })
  assert.deepEqual(state.coverage('heard'), { count: 2, partial: true })
  assert.equal(state.coverage('artists'), null)
  assert.equal(state.exclusions().artistIds.size, 0)
  await state.change('artists', true, { api })
  await state.change('heard', false)
  assert.deepEqual(state.coverage('artists'), { count: 1, partial: true })
  assert.deepEqual(state.exclusions().songIds, new Set([1, 2]))
  await state.change('heard', true, { api })
  assert.deepEqual(calls, [['exclusions', { scope: 'listening' }]])
  await state.change('heard', false)
  await state.change('artists', false)
  await state.change('artists', true, { api })
  assert.equal(calls.length, 2)
})

test('只合并已启用范围，去重并隔离输入与输出快照', async () => {
  const state = createFilterState()
  const replies = {
    listening: listening(),
    likes: records({ songIds: [2, 3] }),
    albums: records({ albumIds: [11] }),
  }
  const api = async (_, { scope }) => replies[scope]
  for (const key of ['artists', 'heard', 'albums', 'likes']) await state.change(key, true, { api })
  replies.likes.songIds.push(44)
  state.exclusions().albumIds.clear()
  assert.deepEqual(state.exclusions(), {
    songIds: new Set([1, 2, 3]), artistIds: new Set([9]), albumIds: new Set([11]),
    requireArtist: true, requireAlbum: true, listeningIds: new Set([1, 2]),
  })
  await state.change('heard', false)
  assert.deepEqual(state.exclusions().songIds, new Set([1, 2, 3]))
  await state.change('artists', false)
  assert.deepEqual(state.exclusions().songIds, new Set([2, 3]))
  state.clear()
  assert.deepEqual(state.exclusions(), createFilterState().exclusions())
  assert.equal(state.coverage('likes'), null)
})

test('失效、错误或格式异常时不启用，不覆盖其他筛选，保留状态码供页面处理', async () => {
  const state = createFilterState()
  await state.change('albums', true, { api: async () => records() })
  assert.deepEqual(state.coverage('albums'), { count: 0, partial: false })
  for (const data of [null, {}, records({ partial: 1 }), records({ songIds: ['private'] }),
    records({ artistIds: [0] }), records({ songIds: [Number.MAX_SAFE_INTEGER + 1] })]) {
    await assert.rejects(state.change('heard', true, { api: async () => data }), /数据不完整/)
  }
  for (const status of [401, 403, 409, 429]) {
    const error = Object.assign(new Error('无法读取'), { status })
    await assert.rejects(state.change('heard', true, { api: async () => { throw error } }), { status })
  }
  assert.equal(state.active('heard'), false)
  assert.equal(state.active('albums'), true)
  assert.equal(state.exclusions().requireAlbum, true)
})

test('取消、关闭或清空时中止请求，迟到的响应不能覆盖新会话', async () => {
  for (const action of ['abort', 'disable', 'clear']) {
    const state = createFilterState()
    const parent = new AbortController()
    const old = Promise.withResolvers()
    let signal
    const pending = state.change('likes', true, {
      signal: parent.signal,
      api(_, __, local) { signal = local; return old.promise },
    })
    assert.equal(state.active('likes'), false)
    if (action === 'abort') parent.abort()
    if (action === 'disable') await state.change('likes', false)
    if (action === 'clear') state.clear()
    assert.ok(signal.aborted)
    await assert.rejects(pending, { name: 'AbortError' })
    await state.change('likes', true, { api: async () => records({ songIds: [7] }) })
    old.resolve(records({ songIds: [99] }))
    await old.promise
    assert.deepEqual(state.exclusions().songIds, new Set([7]))
  }
})

test('已取消时不查询，超时后不保留任何标识，允许用户重试', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const state = createFilterState()
  const parent = new AbortController()
  parent.abort()
  let signal
  const api = (_, __, local) => { signal = local; return new Promise(() => {}) }
  await assert.rejects(state.change('artists', true, { api, signal: parent.signal }), { name: 'AbortError' })
  assert.equal(signal, undefined)
  const pending = state.change('artists', true, { api })
  t.mock.timers.tick(35000)
  await assert.rejects(pending, /超时/)
  assert.ok(signal.aborted)
  assert.equal(state.coverage('artists'), null)
  await state.change('artists', true, { api: listening })
  assert.deepEqual(state.exclusions().artistIds, new Set([9]))
})
