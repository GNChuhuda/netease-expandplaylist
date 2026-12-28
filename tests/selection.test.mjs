import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, publish } from '../web/expand.mjs'
import { createSelection } from '../web/selection.mjs'

async function fixture() {
  const originals = [
    { id: '8', name: '月色', artist: '小林', albumId: 7, album: '夜行' },
    { id: 2, name: '远方', artist: 'Lee', albumId: 4, album: '清晨' },
    { id: 5, name: '独唱' },
  ]
  return analyze({
    source: { id: 10, name: '测试歌单', count: 4 },
    delay: 0,
    async api(method, { id }) {
      if (method === 'tracks')
        return { songs: originals, total: 4, nextOffset: 4 }
      assert.equal(method, 'album')
      if (id === 4) return { songs: [] }
      return {
        songs: [
          originals[0],
          ...Array.from({ length: 205 }, (_, i) => ({
            id: 100 + i,
            name: 'Track ' + i,
            artist: i % 2 ? '小林' : 'Lee',
            albumId: '7',
            album: '夜行',
          })),
        ],
      }
    },
  })
}

test('默认空选，空结果不会创建歌单', async () => {
  const selection = createSelection(await fixture())
  assert.equal(selection.size, 0)
  assert.deepEqual(selection.list('selected'), [])
  const calls = []
  await assert.rejects(
    publish({
      result: selection.selectedResult(),
      name: '自选',
      api: async (method) => calls.push(method),
    }),
    /没有可以添加的歌曲/,
  )
  assert.deepEqual(calls, [])
})

test('跨页选择、搜索和取消批量选择保留其他勾选项', async () => {
  const selection = createSelection(await fixture())
  const [first] = selection.list('original', '月色')
  assert.equal(selection.list('original').length, 3)
  assert.equal(selection.list('added').length, 205)
  assert.equal(selection.list('all', '  夜行  ').length, 206)
  assert.equal(selection.list('original', 'lee').length, 1)
  assert.equal(selection.isOriginal({ id: 8 }), true)
  selection.toggle(first, true)
  selection.toggle({ id: 8 }, true)
  selection.toggle({ id: 99999 }, true)
  assert.equal(selection.size, 1)
  const matches = selection.list('added', 'track LEE 夜行')
  assert.equal(matches.length, 103)
  const page1 = matches.slice(0, 60)
  const page2 = matches.slice(60)
  selection.setMany(page2, true)
  selection.setMany(page1, true)
  assert.equal(selection.size, 104)
  assert.equal(selection.isOriginal(page2[0]), false)
  selection.setMany(page1, false)
  assert.deepEqual(selection.list('selected', 'lee'), page2)
  assert.equal(selection.has(first), true)
  selection.toggle(first, false)
  assert.deepEqual(selection.list('selected'), page2)
})

test('只统计所选原曲和新增曲目，快照不会更改完整扩展结果', async () => {
  const full = await fixture()
  const before = structuredClone(full)
  const selection = createSelection(full)
  selection.toggle(full.songs.at(-1), true)
  selection.toggle(full.songs[2], true)
  selection.toggle(full.songs[0], true)
  const snapshot = selection.selectedResult()
  assert.deepEqual(snapshot, {
    songs: [full.songs[0], full.songs[2], full.songs.at(-1)],
    albums: [full.albums[0]],
    originalCount: 2,
    addedCount: 1,
    missingCount: 0,
    unavailableCount: 0,
    unavailableAlbums: 0,
  })
  snapshot.songs[0].name = '已更改'
  snapshot.albums[0].name = '已更改'
  selection.setMany(selection.list('original'), false)
  const additions = selection.selectedResult()
  assert.equal(additions.originalCount, 0)
  assert.equal(additions.addedCount, 1)
  assert.deepEqual(additions.albums, [full.albums[0]])
  assert.equal(snapshot.songs.length, 3)
  assert.deepEqual(full, before)
  assert.equal(createSelection(full).size, 0)
})

test('确认后只按分析顺序分批写入选中歌曲，每批最多 100 首', async () => {
  const full = await fixture()
  const selection = createSelection(full)
  selection.setMany(selection.list('added', 'lee').reverse(), true)
  selection.toggle(full.songs[1], true)
  const calls = []
  await publish({
    result: selection.selectedResult(),
    name: '自选',
    delay: 0,
    async api(method, body) {
      calls.push([method, body])
      if (method === 'create') return { id: 77 }
      return {}
    },
  })
  const ids = [2, ...Array.from({ length: 103 }, (_, i) => 100 + 2 * i)]
  assert.deepEqual(calls, [
    ['create', { name: '自选', privacy: 10 }],
    ['add', { id: 77, ids: ids.slice(0, 100) }],
    ['add', { id: 77, ids: ids.slice(100) }],
  ])
})
