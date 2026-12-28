import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, publish } from '../docs/expand.mjs'

const source = { id: 1, name: '测试歌单', count: 3 }
const songs = (length) => Array.from({ length }, (_, i) => ({ id: i + 1 }))

test('保留原曲及其顺序，无专辑的原曲也保留，专辑和新增曲目去重', async () => {
  const first = {
    id: 30,
    albumId: 3,
    album: '夜',
    cover: 'a.jpg',
    artist: '甲',
  }
  const original = [
    first,
    { id: 4, albumId: '3' },
    { id: 5, albumId: 0 },
    { id: 6, albumId: 8 },
  ]
  const albumIds = []
  const progress = []
  const result = await analyze({
    source: { ...source, count: original.length },
    delay: 0,
    onProgress: (p) => progress.push(p),
    async api(method, { id }) {
      if (method === 'tracks') return { songs: original }
      assert.equal(method, 'album')
      albumIds.push(id)
      return { songs: [{ id: '30' }, { id: 7 }, { id: id + 10 }] }
    },
  })
  assert.deepEqual(albumIds, [3, 8])
  assert.deepEqual(result.albums[0], {
    id: 3,
    name: '夜',
    cover: 'a.jpg',
    artist: '甲',
  })
  assert.deepEqual(result.songs, [
    ...original,
    { id: 7 },
    { id: 13 },
    { id: 18 },
  ])
  assert.equal(result.originalCount, 4)
  assert.equal(result.addedCount, 3)
  assert.equal(result.missingCount, 1)
  assert.equal(result.unavailableCount, 0)
  assert.equal(progress.at(-1).done, 2)
})

test('读取超过 1000 首的歌单，按实际总数和服务端偏移跳过不可用歌曲', async () => {
  const all = songs(1002)
  const offsets = []
  const result = await analyze({
    source,
    delay: 0,
    async api(method, { id, offset, limit }) {
      assert.equal(method, 'tracks')
      assert.equal(id, source.id)
      offsets.push(offset)
      const page = all.slice(offset, offset + limit)
      return {
        songs: page.filter((s) => s.id !== 10),
        total: all.length,
        nextOffset: offset + page.length,
      }
    },
  })
  assert.deepEqual(offsets, [0, 500, 1000])
  assert.equal(result.originalCount, 1001)
  assert.equal(result.unavailableCount, 1)
  assert.equal(result.songs.at(-1).id, 1002)
})

test('空歌单、缺页和异常专辑返回均不会产出不完整的分析结果', async () => {
  await assert.rejects(
    analyze({ source, api: async () => ({ songs: [], total: 0 }) }),
    /没有可用歌曲/,
  )
  await assert.rejects(
    analyze({ source, api: async () => ({ songs: [] }) }),
    /完整歌单/,
  )
  await assert.rejects(
    analyze({
      source,
      api: async (method) =>
        method === 'tracks' ? { songs: [{ id: 1, albumId: 7 }], total: 1 } : {},
    }),
    /歌曲数据不完整/,
  )
})

test('分析时取消可立即中止请求间的等待，不读取后续专辑', async () => {
  const controller = new AbortController()
  const methods = []
  await assert.rejects(
    analyze({
      source,
      signal: controller.signal,
      delay: 5000,
      async api(method, _, signal) {
        assert.equal(signal, controller.signal)
        methods.push(method)
        if (method === 'tracks')
          return { songs: songs(3).map(({ id }) => ({ id, albumId: id })) }
        setTimeout(() => controller.abort(), 1)
        return { songs: [] }
      },
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(methods, ['tracks', 'album'])
})

const prepared = {
  result: { songs: songs(201) },
  name: ' 测试 ',
  privacy: 0,
  delay: 0,
}

test('下架专辑保留原曲并提示，连接故障不能误报为下架', async () => {
  const run = (status) =>
    analyze({
      source,
      delay: 0,
      async api(method) {
        if (method === 'tracks')
          return { songs: [{ id: 1, albumId: 5 }], total: 1 }
        throw Object.assign(new Error('读取失败'), { status })
      },
    })
  const result = await run(404)
  assert.equal(result.unavailableAlbums, 1)
  assert.equal(result.songs[0].id, 1)
  await assert.rejects(run(502), { status: 502 })
})

test('只向新歌单分批写入，每批最多 100 首，进度以已确认的批次为准', async () => {
  const done = []
  const requests = []
  const playlistId = await publish({
    ...prepared,
    onProgress: (p) => done.push(p.done),
    async api(method, body) {
      requests.push({ method, body })
      return method === 'create' ? { id: '88' } : {}
    },
  })
  assert.equal(playlistId, 88)
  assert.deepEqual(requests.shift(), {
    method: 'create',
    body: { name: '测试', privacy: 0 },
  })
  assert.deepEqual(
    requests.map((r) => [r.method, r.body.id, r.body.ids.length]),
    [
      ['add', 88, 100],
      ['add', 88, 100],
      ['add', 88, 1],
    ],
  )
  assert.deepEqual(
    requests.flatMap((r) => r.body.ids),
    prepared.result.songs.map((s) => s.id),
  )
  assert.deepEqual(done, [0, 0, 100, 200, 201])
})

test('写入中断时保留新歌单 ID 和已确认的歌曲数量，避免重试创建', async () => {
  const methods = []
  await assert.rejects(
    publish({
      ...prepared,
      async api(method) {
        methods.push(method)
        if (method === 'create') return { id: 88 }
        if (methods.length === 3)
          throw Object.assign(new Error('登录已过期'), { status: 401 })
        return {}
      },
    }),
    { message: '登录已过期', status: 401, newPlaylistId: 88, written: 100 },
  )
  assert.deepEqual(methods, ['create', 'add', 'add'])
})

test('创建前校验歌曲与名称，未取得新歌单 ID 时不写入', async () => {
  const methods = []
  const api = async (method) => {
    methods.push(method)
    return {}
  }
  await assert.rejects(publish({ ...prepared, name: '  ', api }), /名称/)
  await assert.rejects(
    publish({ ...prepared, result: { songs: [{ id: 0 }] }, api }),
    /歌曲数据/,
  )
  await assert.rejects(publish({ ...prepared, api }), /新歌单 ID/)
  assert.deepEqual(methods, ['create'])
})
