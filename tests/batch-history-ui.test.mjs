import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

async function openHistory(t) {
  const { window, document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  const byId = id => document.getElementById(id)
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  const scope = { addEventListener() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, { window: scope, document, Event: window.Event })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 })
  const song = id => ({ id, name: '歌曲' + id, albumId: id % 10 === 0 ? 1 : id, artists: [{ id }] })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const { publicOnly, offset, limit } = JSON.parse(options.body)
    calls.push(publicOnly ? '公开歌单 ' + offset : method)
    if (method === 'related') return Response.json({ playlists: [{ id: 88 }] })
    if (method !== 'tracks') return Response.json({ songs: [] })
    if (!publicOnly) return Response.json({ songs: [song(1)], total: 1 })
    const songs = Array.from({ length: limit }, (_, i) => song(100 + offset + i))
    return Response.json({ songs, total: 120, nextOffset: offset + limit })
  })
  const { openDiscovery } = await import('../web/discover-view.mjs')
  const controller = new AbortController()
  t.after(() => controller.abort())
  const cache = {}
  await openDiscovery({
    source: { id: 77, name: '样本', count: 1 }, cache, signal: controller.signal,
    change: assert.fail, changed() {}, expired: assert.fail,
  })
  const rows = () => [...byId('pickList').querySelectorAll('strong')].map(el => el.textContent)
  const box = i => byId('pickList').querySelectorAll('input')[i]
  function pick(i, checked = true) {
    box(i).checked = checked
    box(i).dispatchEvent(new Event('change', { bubbles: true }))
  }
  async function ready(count) {
    for (let i = 0; i < 30 && cache.discovery?.preparedCount !== count; i++) {
      t.mock.timers.tick(250)
      await flush()
    }
    assert.equal(cache.discovery?.preparedCount, count)
  }
  byId('recLimit').value = '10'
  byId('excludeAlbums').checked = false
  byId('startDiscovery').click()
  await ready(10)
  return { byId, rows, box, pick, ready, calls, state: cache.discovery }
}

test('逐批回看与补选不消耗预加载，筛选只改新批，重排清空历史但保留勾选', async t => {
  const { byId, rows, box, pick, ready, calls, state } = await openHistory(t)
  const history = [rows()]
  for (let i = 2; i <= 4; i++) {
    await byId('nextBatch').onclick()
    assert.equal(state.number, i)
    history.push(rows())
    await ready(10)
  }
  // The fifth batch already needs a second public page. Going backwards
  // must leave both the extra page and its ranked recommendations untouched.
  assert.equal(new Set(history.flat()).size, 40)
  assert.deepEqual(calls.filter(key => key.startsWith('公开歌单')), ['公开歌单 0', '公开歌单 40'])
  const requests = calls.length
  async function travel(button, target) {
    assert.ok(!byId(button).hidden && !byId(button).disabled)
    byId(button).click()
    await flush()
    assert.equal(state.number, target)
    assert.equal(state.latestNumber, history.length)
    assert.deepEqual(rows(), history[target - 1])
    assert.equal(byId('nextBatch').textContent.trim(), target < history.length ? '下一批' : '换一批')
    assert.equal(calls.length, requests)
  }
  pick(2)
  assert.match(byId('prevBatch').textContent, /上一批/)
  for (const i of [3, 2, 1]) await travel('prevBatch', i)
  assert.ok(byId('prevBatch').hidden || byId('prevBatch').disabled)
  assert.equal(state.preparedCount, 10)
  pick(1)
  const picked = [history[3][2], history[0][1]]
  byId('showPicked').click()
  assert.deepEqual(rows(), picked)
  byId('showBatch').click()
  assert.deepEqual(rows(), history[0])
  assert.ok(box(1).hasAttribute('checked'))
  await travel('nextBatch', 2)
  await travel('nextBatch', 3)
  await travel('nextBatch', 4)
  assert.ok(box(2).hasAttribute('checked'))
  assert.equal(state.preparedCount, 10)
  await byId('nextBatch').onclick()
  assert.equal(state.number, 5)
  history.push(rows())
  assert.equal(new Set(history.flat()).size, 50)
  await ready(10)

  await travel('prevBatch', 4)
  await travel('prevBatch', 3)
  await travel('prevBatch', 2)
  byId('excludeAlbums').checked = true
  byId('excludeAlbums').onchange()
  byId('recLimit').value = '30'
  byId('recLimit').onchange()
  assert.deepEqual(rows(), history[1])
  await travel('nextBatch', 3)
  assert.match(byId('latestBatch').textContent, /回到最新/)
  await travel('latestBatch', 5)
  await ready(30)
  await byId('nextBatch').onclick()
  assert.equal(state.number, 6)
  assert.equal(rows().length, 30)
  assert.ok(rows().every(name => !name.endsWith('0')))
  assert.equal(new Set([...history.flat(), ...rows()]).size, 80)
  assert.equal(calls.length, requests)
  assert.match(byId('firstBatch').textContent, /重排首批/)
  byId('firstBatch').click()
  assert.equal(state.number, 1)
  assert.equal(state.latestNumber, 1)
  assert.ok(byId('prevBatch').hidden || byId('prevBatch').disabled)
  assert.ok(byId('latestBatch').hidden || byId('latestBatch').disabled)
  assert.equal(rows().length, 30)
  byId('showPicked').click()
  assert.deepEqual(rows(), picked)
})

test('批次选择器逐批统计已选，跳转补选保留预加载，重排后按新批次计数', async t => {
  const { byId, rows, box, pick, ready, calls, state } = await openHistory(t)
  const menu = byId('batchJump')
  let counts = {}
  function checkCounts(total) {
    assert.deepEqual([...menu.options].map(el => [el.value, el.textContent]),
      Array.from({ length: total }, (_, i) =>
        [String(i + 1), '第 ' + (i + 1) + ' 批（已选 ' + (counts[i + 1] || 0) + ' 首）']))
  }
  function position(current, total) {
    assert.equal(byId('batchPosition').textContent, current + ' / ' + total)
    assert.equal(menu.value, String(current))
    assert.equal(menu.disabled, total === 1)
    checkCounts(total)
  }
  position(1, 1)
  const history = [rows()]
  while (history.length < 10) {
    await byId('nextBatch').onclick()
    await ready(10)
    history.push(rows())
  }
  position(10, 10)
  const requests = calls.length
  async function jump(target) {
    menu.value = String(target)
    menu.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    position(target, 10)
    assert.deepEqual(rows(), history[target - 1])
    assert.equal(state.preparedCount, 10)
    assert.equal(calls.length, requests)
  }
  pick(4)
  counts[10] = 1
  position(10, 10)
  // An unavailable batch must not advance or consume the prepared songs.
  menu.value = '11'
  menu.dispatchEvent(new Event('change', { bubbles: true }))
  position(10, 10)
  assert.deepEqual(rows(), history[9])
  assert.equal(state.preparedCount, 10)
  await jump(3)
  for (const checked of [true, false]) {
    byId('recAll').checked = checked
    byId('recAll').dispatchEvent(new Event('change', { bubbles: true }))
    counts[3] = checked ? 10 : 0
    position(3, 10)
  }
  for (let i = 0; i < 5; i++) {
    pick(i)
    counts[3] = i + 1
    position(3, 10)
  }
  await jump(10)
  assert.ok(box(4).hasAttribute('checked'))
  byId('showPicked').click()
  assert.ok(menu.disabled)
  assert.deepEqual(rows(), [history[9][4], ...history[2].slice(0, 5)])
  pick(1, false)
  counts[3] = 4
  checkCounts(10)
  const picked = [history[9][4], ...history[2].slice(1, 5)]
  assert.deepEqual(rows(), picked)
  byId('showBatch').click()
  position(10, 10)
  await jump(3)
  assert.ok(!box(0).hasAttribute('checked'))
  assert.ok(box(1).hasAttribute('checked'))
  byId('latestBatch').click()
  position(10, 10)
  assert.deepEqual(rows(), history[9])
  assert.equal(state.preparedCount, 10)
  await byId('nextBatch').onclick()
  position(11, 11)
  assert.equal(new Set([...history.flat(), ...rows()]).size, 110)
  assert.equal(calls.length, requests)
  // Four picks from batch 3 now belong to batch 1. The batch 10 pick
  // remains selected but has not appeared in this round yet.
  byId('recLimit').value = '30'
  byId('recLimit').onchange()
  byId('firstBatch').click()
  counts = { 1: 4 }
  position(1, 1)
  assert.deepEqual(rows().filter(title => picked.includes(title)), picked.slice(1))
  byId('showPicked').click()
  assert.deepEqual(rows(), picked)
  byId('showBatch').click()
  for (let n = 2; n <= 4; n++) {
    await byId('nextBatch').onclick()
    if (n === 4) counts[4] = 1
    position(n, n)
  }
  assert.ok(rows().includes(picked[0]))
})
