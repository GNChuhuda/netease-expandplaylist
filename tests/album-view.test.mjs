import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseHTML } from 'linkedom'
import { createSelection } from '../web/selection.mjs'

const track = (id, albumId) => ({
  id, name: '歌曲' + id, albumId, album: '海岸线', artist: '演示' + albumId,
})
function fixture() {
  return {
    songs: [track(1, 11), track(2, '22'), track(3, '11'), track(4, 22), track(5, 11)],
    originalCount: 2, addedCount: 3, skippedBackingCount: 2,
    albums: [
      { id: 11, name: '海岸线', albumArtist: '北方乐团' },
      { id: 22, name: '海岸线', artist: '特别合作' },
    ],
  }
}

async function setup(t, result = fixture()) {
  const { window, document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.assign(globalThis, { window, document })
  t.mock.method(globalThis, 'fetch', assert.fail)
  const { openPicker } = await import('../web/picker.mjs')
  const $ = id => document.getElementById(id)
  const cache = { result }
  const controller = new AbortController()
  t.after(() => controller.abort())
  const open = () => openPicker({
    source: { id: 12, count: result.originalCount, name: '示例' },
    signal: controller.signal, cache, changed() {}, change: assert.fail, expired: assert.fail,
  })
  await open()
  const row = (i = 0) => $('pickList').children[i]
  const box = i => row(i).querySelector('[data-select-album]')
  const expand = i => row(i).querySelector('.pick-album-open')
  const songs = i => [...row(i).querySelectorAll('[data-position]')]
  const picked = () => cache.selection.selectedResult().songs.map(song => song.id)
  const view = name => $('pickView').querySelector('[data-view="' + name + '"]').click()
  const tab = name => $('pickTabs').querySelector('[data-kind="' + name + '"]').click()
  function check(input, value) {
    input.checked = value
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  function search(text) {
    $('pickQuery').value = text
    $('pickQuery').dispatchEvent(new window.Event('input'))
  }
  return { $, cache, open, row, box, expand, songs, picked, view, tab, check, search }
}

test('按专辑编号分组，同名专辑和缺失编号的歌曲不会相互带入', () => {
  const data = fixture()
  data.songs.push(track(7, undefined), track(8, 0))
  const selector = createSelection(data)
  const groups = selector.albumGroups()
  assert.deepEqual(groups.map(group => group.songs.map(song => song.id)), [[1, 3, 5], [2, 4], [7], [8]])
  assert.deepEqual(groups.map(group => group.originalCount), [1, 1, 0, 0])
  const [search] = selector.albumGroups(selector.list('added', '北方乐团'))
  assert.deepEqual(search.shown.map(song => song.id), [3, 5])
  selector.setMany(search.shown, true)
  selector.setMany(groups[2].shown, true)
  const snapshot = selector.selectedResult()
  assert.equal(snapshot.skippedBackingCount, 2)
  assert.deepEqual(snapshot.songs.map(song => song.id), [3, 5, 7])
})

test('专辑与歌曲视图共享勾选及半选状态，展开与收起均不会自动勾选', async t => {
  const { $, row, box, expand, songs, picked, view, check } = await setup(t)
  assert.match($('pickBody').textContent, /已跳过 2 首伴奏，仅过滤新增曲目/)
  assert.equal($('pickList').children.length, 5)
  check(row().querySelector('input'), true)
  view('albums')
  assert.equal($('pickList').children.length, 2)
  assert.equal(box().indeterminate, true)
  assert.match(row().textContent, /原曲 1/)
  assert.match(row().textContent, /新增 2/)
  assert.match(row().textContent, /已选 1 \/ 3/)
  assert.equal(expand().getAttribute('aria-expanded'), 'false')
  expand().querySelector('strong').click()
  assert.equal(expand().getAttribute('aria-expanded'), 'true')
  assert.equal($(expand().getAttribute('aria-controls')).hidden, false)
  assert.equal(songs().length, 3)
  assert.deepEqual(picked(), [1])
  check(box(), true)
  assert.equal(box().indeterminate, false)
  assert.ok(songs().every(input => input.checked))
  assert.deepEqual(picked(), [1, 3, 5])
  check(songs()[1], false)
  assert.equal(box().indeterminate, true)
  assert.match(row().textContent, /已选 2 \/ 3/)
  expand().click()
  assert.deepEqual(picked(), [1, 5])
  check(box(1), true)
  view('songs')
  assert.deepEqual(picked(), [1, 2, 4, 5])
  view('albums')
  check(box(1), false)
  assert.deepEqual(picked(), [1, 5])
})

test('筛选后的组勾选和取消只处理匹配的歌曲，已选页取消后不误操作其他专辑', async t => {
  const { $, box, row, check, search, view, tab, picked } = await setup(t)
  view('albums')
  tab('original')
  check(box(), true)
  assert.deepEqual(picked(), [1])
  tab('added')
  assert.equal(box().checked, false)
  assert.equal(box().indeterminate, false)
  assert.match(row().textContent, /匹配项/)
  assert.match(row().textContent, /已选 1 \/ 3/)
  search('歌曲5')
  check(box(), true)
  assert.deepEqual(picked(), [1, 5])
  check(box(), false)
  assert.deepEqual(picked(), [1])
  search('')
  check($('pickAll'), true)
  assert.deepEqual(picked(), [1, 3, 4, 5])
  tab('selected')
  check(box(), false)
  assert.deepEqual(picked(), [4])
  assert.equal($('pickList').children.length, 1)
  check(box(), false)
  assert.deepEqual(picked(), [])
  assert.equal($('pickAll').disabled, true)
})

test('专辑分页不拆专辑，跨视图保留页码，长专辑和全选结果均按完整匹配集合处理', async t => {
  const originals = Array.from({ length: 11 }, (_, i) => track(i + 1, i + 1))
  const extra = Array.from({ length: 40 }, (_, i) => track(i + 21, 11))
  const result = { songs: [...originals, ...extra], originalCount: 11, addedCount: 40, albums: [] }
  const { $, row, box, check, expand, songs, view, picked } = await setup(t, result)
  view('albums')
  assert.equal($('pickList').children.length, 10)
  assert.equal($('pickPosition').textContent, '1 / 2')
  $('pickNext').click()
  expand().click()
  assert.equal(songs().length, 41)
  check(box(), true)
  assert.equal(picked().length, 41)
  view('songs')
  assert.equal($('pickList').children.length, 30)
  assert.equal($('pickPosition').textContent, '1 / 2')
  check(row().querySelector('input'), true)
  view('albums')
  assert.equal($('pickPosition').textContent, '2 / 2')
  assert.equal(songs().length, 41)
  assert.equal(box().checked, true)
  check($('pickAll'), true)
  assert.equal(picked().length, 51)
  check(box(), false)
  assert.equal(picked().length, 10)
  $('pickClear').click()
  assert.deepEqual(picked(), [])
})

test('重新分析仅保留仍可选的歌曲，专辑视图、搜索和展开状态继承且名称安全转义', async t => {
  const result = fixture()
  result.albums[0].name = '<img src=x onerror="x">'
  const { $, cache, open, expand, row, box, check, search, view, picked } = await setup(t, result)
  view('albums')
  search('北方乐团')
  expand().click()
  assert.equal(row().querySelector('img'), null)
  check(box(), true)
  cache.previousPicks = cache.selection.list('selected')
  delete cache.selection
  cache.result = { ...result, songs: result.songs.slice(0, 2), addedCount: 0,
    skippedAlbums: [{ id: 11, name: '示例', types: ['ost'] }],
  }
  await open()
  assert.equal($('pickQuery').value, '北方乐团')
  assert.equal(expand().getAttribute('aria-expanded'), 'true')
  assert.ok(box().checked)
  assert.deepEqual(picked(), [1])
  assert.equal(cache.selection.selectedResult().skippedAlbums[0].id, 11)
  assert.match($('pickBody').textContent, /已取消 2 首/)
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})
