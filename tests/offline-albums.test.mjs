import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'
import { demoApi, samples } from '../docs/demo.mjs'
import { analyze } from '../docs/expand.mjs'
import { parseLibrary, makeLibrary } from '../docs/library.mjs'

function fixture() {
  return {
    tracks: [
      { id: 1, name: '原曲', albumId: 10, album: '同名', artist: '甲' },
      { id: 2, name: '合辑', albumId: 10, album: '同名', artist: '乙', albumArtist: '群星' },
      { id: 3, name: '另一首', albumId: 20, album: '<b>海</b> 电影原声带' },
      { id: 4, name: '片尾', albumId: 20, album: '<b>海</b> 电影原声带' },
      { id: 5, name: '普通', albumId: 30, album: '同名', artist: '甲' },
      { id: 6, name: '补全', albumId: 30, album: '同名', artist: '甲' },
    ],
    playlists: [
      { id: 11, name: '第一张', songIds: [1, 3, 5] },
      { id: 12, name: '另一张', songIds: [5] },
    ],
  }
}

test('离线导入只读取可选的专辑类型、子类型和专辑歌手文本，不混用曲目歌手', async () => {
  const data = fixture()
  Object.assign(data.tracks[0], { albumType: ' 合集 ', albumSubType: '录音室', other: '不导出' })
  const { api } = parseLibrary(data)
  const result = await api('album', { id: 10 })
  assert.deepEqual(result.album, { name: '同名', type: '合集', subType: '录音室', artist: '群星' })
  result.album.artist = '更改'
  assert.equal((await api('album', { id: 10 })).album.artist, '群星')
  assert.equal(result.songs[0].artist, '甲')
  assert.ok(!('other' in result.songs[0]))
  for (const field of ['albumArtist', 'albumType', 'albumSubType']) {
    const bad = fixture()
    bad.tracks[0][field] = 'https://example.com'
    assert.throws(() => parseLibrary(bad), /链接/)
    assert.throws(() => makeLibrary(data.playlists[0], {
      songs: data.tracks,
      originalCount: 1,
      albums: [{ id: 10, [field]: 'https://example.com' }],
    }), /链接/)
    bad.tracks[0][field] = { name: '内嵌对象' }
    assert.throws(() => parseLibrary(bad), /文字/)
    bad.tracks[0][field] = '文'.repeat(513)
    assert.throws(() => parseLibrary(bad), /512/)
  }
})

test('本机导出的曲库允许离线重新选择特殊专辑，且不包含无关缓存条目', async () => {
  const { playlists, api } = parseLibrary(fixture())
  const source = playlists[0]
  const albumCache = new Map()
  const result = await analyze({ source, api, delay: 0, albumTypes: [], albumCache })
  albumCache.set(99, { songs: [{ id: 42, albumId: 99, name: '无关曲目' }] })
  const ids = songs => songs.map(song => song.id)
  const exported = makeLibrary(source, result, albumCache)
  assert.deepEqual(ids(result.songs), [1, 3, 5, 6])
  assert.deepEqual(exported.playlists[0].songIds, [1, 3, 5])
  assert.deepEqual(ids(exported.tracks).sort(), [1, 2, 3, 4, 5, 6])
  assert.equal(exported.tracks[0].albumArtist, '群星')
  assert.equal(exported.tracks[0].artist, '甲')
  const again = parseLibrary(exported)
  const next = albumTypes => analyze({ source, api: again.api, delay: 0, albumTypes })
  assert.deepEqual(ids((await next([])).songs), [1, 3, 5, 6])
  assert.deepEqual(ids((await next(['various', 'ost'])).songs), [1, 3, 5, 2, 4, 6])
})

test('本机曲库保留核对过的专辑名，离线重新分析时多类专辑只按首选类别扩展', async () => {
  const source = { id: 5, name: '音乐', count: 1 }
  const songs = [1, 2].map(id => ({ id, name: '曲目' + id, album: '演出', albumId: 22 }))
  const name = '第 2 期 电影原声带 演唱会 Live'
  const albumCache = new Map()
  const result = await analyze({
    source, delay: 0, albumCache,
    api: async method => method === 'tracks'
      ? { songs: songs.slice(0, 1) }
      : { songs, album: { name, artist: '群星' } },
  })
  const exported = makeLibrary(source, result, albumCache)
  assert.deepEqual(exported.tracks.map(t => t.album), [name, name])
  const { api } = parseLibrary(exported)
  const run = albumTypes => analyze({ source, api, delay: 0, albumTypes })
  assert.equal((await run(['ost', 'live', 'various'])).addedCount, 0)
  assert.equal((await run(['variety'])).addedCount, 1)
})

test('示例歌单包含四类可额外扩展的专辑，每次勾选一类可增加对应曲目', async () => {
  const run = albumTypes => analyze({ source: samples[0], api: demoApi, delay: 0, albumTypes })
  const initial = await run([])
  for (const key of ['ost', 'live', 'various', 'variety']) {
    const selected = await run([key])
    assert.ok(selected.addedCount > initial.addedCount, key)
    assert.equal(selected.originalCount, samples[0].count)
  }
})

test('离线勾选、重算、切换歌单与导出全程使用本地数据，预览转义专辑名', async t => {
  const { document } = parseHTML(await readFile(new URL('../docs/index.html', import.meta.url), 'utf8'))
  const byId = id => document.getElementById(id)
  byId('settingsForm').reset = () => {}
  byId('name').setCustomValidity = () => {}
  byId('modal').showModal = () => { byId('modal').open = true }
  byId('modal').close = () => { byId('modal').open = false }
  Object.assign(globalThis, {
    document, window: { addEventListener() {}, scrollTo() {} },
    location: { hostname: 'example.org', pathname: '/offline/' },
    IntersectionObserver: class { observe() {} },
    FormData: class {
      get(name) { return document.querySelector('input[name="' + name + '"][checked]')?.value }
      getAll(name) {
        return [...document.querySelectorAll('input[name="' + name + '"]')]
          .filter(input => input.checked).map(input => input.value)
      }
    },
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const network = t.mock.method(globalThis, 'fetch', assert.fail)
  let file
  t.mock.method(URL, 'createObjectURL', blob => { file = blob; return 'blob:export' })
  await import('../docs/studio.mjs')
  byId('historyNav').click()
  const input = byId('libraryFile')
  await input.onchange({ target: { files: [{ size: 123, text: async () => JSON.stringify(fixture()) }] } })
  const submit = async () => {
    const target = byId('settingsForm')
    target.onsubmit({ target, preventDefault() {} })
    await flush()
    assert.equal(byId('modalTitle').textContent, '扩展预览')
    return [...byId('tracks').querySelectorAll('strong')].map(el => el.textContent)
  }
  const choices = [...byId('albumTypes').querySelectorAll('input')]
  assert.deepEqual(choices.map(input => input.value), ['ost', 'live', 'various', 'variety'])
  assert.ok(choices.every(input => !input.checked))
  assert.deepEqual(await submit(), ['原曲', '另一首', '普通', '补全'])
  assert.match(document.querySelector('.album-skipped summary').textContent, /已跳过 2 张专辑的扩展/)
  assert.ok(!document.querySelector('.album-skipped b'))
  assert.match(document.querySelector('.album-skipped').textContent, /<b>海<\/b>.*OST 原声带/)
  byId('actions').lastElementChild.click()
  const json = JSON.parse(await file.text())
  assert.deepEqual(json.playlists[1].songIds, [1, 3, 5, 6])
  assert.equal(json.tracks.length, 6)
  byId('close').click()
  byId('exportType').querySelector('[value="json"]').removeAttribute('checked')
  byId('exportType').querySelector('[value="txt"]').setAttribute('checked', '')
  choices[0].checked = choices[2].checked = true
  assert.equal((await submit()).length, 6)
  assert.equal(document.querySelector('.album-skipped'), null)
  byId('close').click()
  choices[2].checked = false
  assert.deepEqual(await submit(), ['原曲', '另一首', '普通', '片尾', '补全'])
  byId('actions').lastElementChild.click()
  assert.equal(await file.text(), '1\n3\n5\n4\n6')
  byId('close').click()
  byId('playlists').lastElementChild.click()
  assert.deepEqual(await submit(), ['普通', '补全'])
  assert.equal(network.mock.callCount(), 0)
})
