import assert from 'node:assert/strict'
import test from 'node:test'
import { analyze } from '../docs/expand.mjs'
import { parseLibrary, makeLibrary } from '../docs/library.mjs'

function fixture() {
  return {
    tracks: [
      { id: 1, name: '甲', artist: '歌手', albumId: 15, album: '同名' },
      { id: 2, name: '乙', albumId: 15, album: '同名' },
      { id: 3, name: '丙', albumId: 16, album: '同名' },
      { id: 4, name: '丁' },
    ],
    playlists: [
      { id: 21, name: '夜晚', songIds: [4, 1] },
      { id: 22, name: '清晨', songIds: [1, 3] },
    ],
  }
}

test('文件曲库按歌单原顺序分页，按专辑 ID 扩展，同名专辑独立', async () => {
  const { playlists, api } = parseLibrary(fixture())
  assert.deepEqual(playlists[0], {
    id: 21,
    name: '夜晚',
    count: 2,
    cover: null,
    owned: true,
  })
  const page = await api('tracks', { id: 21, offset: 1, limit: 1 })
  assert.equal(page.nextOffset, 2)
  assert.equal(page.total, 2)
  assert.deepEqual(
    page.songs.map((s) => s.id),
    [1],
  )
  const first = await analyze({ source: playlists[0], api, delay: 0 })
  assert.deepEqual(
    first.songs.map((s) => s.id),
    [4, 1, 2],
  )
  assert.equal(first.missingCount, 1)
  assert.equal(first.addedCount, 1)
  assert.ok(first.songs.every((s) => s.cover === null))
  const second = await analyze({ source: playlists[1], api, delay: 0 })
  assert.deepEqual(
    second.songs.map((s) => s.id),
    [1, 3, 2],
  )
})

test('导出仅保留必要字段，重新导入可重现原歌单和新增曲目', async () => {
  const data = fixture()
  function rejectCover() {
    throw new Error('封面字段不应被读取')
  }
  Object.defineProperty(data.tracks[0], 'cover', {
    enumerable: true,
    get: rejectCover,
  })
  Object.defineProperty(data.playlists[0], 'avatar', {
    enumerable: true,
    get: rejectCover,
  })
  const { playlists, api } = parseLibrary(data)
  const result = await analyze({ source: playlists[0], api, delay: 0 })
  const source = {
    ...playlists[0],
    user: '私有',
    get cover() {
      return rejectCover()
    },
  }
  const exported = makeLibrary(source, {
    ...result,
    songs: result.songs.map((s) => ({
      ...s,
      get cover() {
        return rejectCover()
      },
      url: 'https://example.com',
      creator: '私有',
    })),
  })
  assert.deepEqual(exported.playlists, [fixture().playlists[0]])
  assert.equal(JSON.stringify(exported).includes('私有'), false)
  assert.equal(JSON.stringify(exported).includes('https:'), false)
  for (const song of exported.tracks) {
    assert.deepEqual(Object.keys(song).sort(), [
      'album',
      'albumId',
      'artist',
      'id',
      'name',
    ])
  }
  const again = parseLibrary(JSON.parse(JSON.stringify(exported)))
  assert.deepEqual(
    await analyze({ source: again.playlists[0], api: again.api, delay: 0 }),
    result,
  )
})

test('文件曲库与原对象隔离，只读且响应取消信号', async () => {
  const data = fixture()
  const { api } = parseLibrary(data)
  data.tracks[0].name = '更改'
  data.playlists[0].songIds.length = 0
  const album = await api('album', { id: 15 })
  assert.equal(album.songs[0].name, '甲')
  assert.throws(() => {
    album.songs[0].name = '更改'
  }, TypeError)
  album.songs.length = 0
  assert.equal((await api('album', { id: 15 })).songs.length, 2)
  assert.equal((await api('tracks', { id: 21 })).songs.length, 2)
  for (const method of ['create', 'add', 'session']) {
    await assert.rejects(api(method), /只读/)
  }
  await assert.rejects(api('tracks', { id: 21, offset: -1 }), /分页/)
  await assert.rejects(api('tracks', { id: 99 }), /找不到/)
  await assert.rejects(api('album', { id: 15 }, AbortSignal.abort()), {
    name: 'AbortError',
  })
})

test('曲目、专辑、歌单和歌单引用仅接受数字形式的正安全整数', () => {
  for (const bad of ['1', 0, -1, 0.5, true, {}, Number.MAX_SAFE_INTEGER + 1]) {
    const data = fixture()
    data.tracks[0].id = bad
    assert.throws(() => parseLibrary(data), /正整数/)
    data.tracks[0].id = 1
    data.tracks[0].albumId = bad
    assert.throws(() => parseLibrary(data), /正整数/)
    data.tracks[0].albumId = null
    data.playlists[0].id = bad
    assert.throws(() => parseLibrary(data), /正整数/)
    data.playlists[0].id = 21
    data.playlists[0].songIds = [bad]
    assert.throws(() => parseLibrary(data), /正整数/)
  }
})

test('缺失、重复、链接和格式错误均提示原因', () => {
  const data = fixture()
  assert.throws(() => parseLibrary(null), /曲库/)
  assert.throws(() => parseLibrary({ ...data, tracks: [] }), /tracks/)
  assert.throws(
    () => parseLibrary({ ...data, tracks: data.tracks.slice(0, 3) }),
    /缺失/,
  )
  assert.throws(
    () => parseLibrary({ ...data, tracks: data.tracks.concat(data.tracks[0]) }),
    /歌曲 ID 1 重复/,
  )
  assert.throws(
    () =>
      parseLibrary({
        ...data,
        playlists: data.playlists.concat(data.playlists[0]),
      }),
    /歌单 ID 21 重复/,
  )
  data.playlists[0].songIds = [1, 1]
  assert.throws(() => parseLibrary(data), /重复/)
  data.playlists[0].songIds = []
  assert.throws(() => parseLibrary(data), /songIds/)
  data.playlists[0].songIds = [1]
  data.tracks[0].artist = 'https://example.com/image.jpg'
  assert.throws(() => parseLibrary(data), /链接/)
  assert.throws(
    () =>
      makeLibrary(data.playlists[0], { songs: data.tracks, originalCount: 1 }),
    /链接/,
  )
  data.tracks[0].artist = { url: 'https://example.com' }
  assert.throws(() => parseLibrary(data), /文字/)
})

test('限制歌曲、歌单、引用数和元数据长度', () => {
  const data = fixture()
  assert.throws(() => parseLibrary({ ...data, tracks: Array(50001) }), /50000/)
  assert.throws(() => parseLibrary({ ...data, playlists: Array(501) }), /500/)
  data.playlists[1].songIds = Array(99999)
  assert.throws(() => parseLibrary(data), /100000/)
  data.tracks[0].name = '歌'.repeat(513)
  assert.throws(() => parseLibrary(data), /512/)
})
