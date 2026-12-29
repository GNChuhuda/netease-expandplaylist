import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

test('逐批回看与补选不消耗预加载，筛选只改新批，重排清空历史但保留勾选', async t => {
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
  function pick(i) {
    box(i).checked = true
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
  const state = cache.discovery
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
