import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

test('均衡发现默认关闭，统计跟随实际查看的批次，切换不改当前批或已选', async t => {
  const { window, document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  const byId = id => document.getElementById(id)
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  const scope = { addEventListener() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, { window: scope, document, Event: window.Event })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 6, 1) })
  const song = id => ({
    id, name: '曲目' + id, albumId: id, artists: [{ id }],
    releaseYear: id % 2 ? 2010 : 2025, popularity: id % 3 ? 94 : 40,
  })
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    const method = new URL(url).pathname.slice(5)
    calls.push(method)
    if (method === 'tracks') return Response.json({ songs: [song(1)], total: 1 })
    if (method === 'similar') return Response.json({ songs: Array.from({ length: 40 }, (_, i) => song(100 + i)) })
    if (method === 'related') return Response.json({ playlists: [] })
    return Response.json({ songs: [] })
  })
  const { openDiscovery } = await import('../web/discover-view.mjs')
  const controller = new AbortController()
  t.after(() => controller.abort())
  const cache = {}
  await openDiscovery({
    source: { id: 77, name: '样本', count: 1 }, cache, signal: controller.signal,
    change: assert.fail, changed() {}, expired: assert.fail,
  })
  async function ready() {
    for (let i = 0; i < 30 && cache.discovery?.preparedCount !== 10; i++) {
      t.mock.timers.tick(250)
      await flush()
    }
    assert.equal(cache.discovery?.preparedCount, 10)
  }
  function check(input, checked) {
    input.checked = checked
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const mode = byId('balanced')
  assert.equal(mode.checked, false)
  byId('recLimit').value = '10'
  check(mode, true)
  assert.deepEqual(calls, [])
  byId('startDiscovery').click()
  assert.ok(mode.disabled)
  await ready()
  const stats = byId('balanceStats')
  const state = cache.discovery
  assert.ok(!mode.disabled && state.options.balanced && !stats.hidden)
  assert.match(byId('pickList').querySelector('.rec-reason').textContent, /年 · 热度 (94|40) · /)
  const first = state.batch
  const count = predicate => first.filter(predicate).length
  assert.equal(byId('balanceYears').textContent,
    '老歌 ' + count(s => s.releaseYear === 2010) + ' · 新歌 ' + count(s => s.releaseYear === 2025))
  assert.equal(byId('balanceHeat').textContent,
    '热门 ' + count(s => s.popularity === 94) + ' · 低热度 ' + count(s => s.popularity === 40))
  const summary = stats.textContent
  check(byId('pickList').querySelector('input'), true)
  check(mode, false)
  await ready()
  assert.equal(state.batch, first)
  assert.ok(!stats.hidden)
  assert.equal(stats.textContent, summary)
  await byId('nextBatch').onclick()
  assert.ok(!state.options.balanced && stats.hidden)
  assert.doesNotMatch(byId('pickList').querySelector('.rec-reason').textContent, /年 · 热度/)
  check(mode, true)
  await ready()
  assert.ok(stats.hidden)
  byId('prevBatch').click()
  assert.ok(!stats.hidden)
  assert.equal(stats.textContent, summary)
  byId('showPicked').click()
  assert.ok(stats.hidden)
  assert.equal(byId('pickList').querySelector('strong').textContent, first[0].name)
  byId('showBatch').click()
  byId('latestBatch').click()
  assert.ok(stats.hidden)
  await byId('nextBatch').onclick()
  assert.ok(state.options.balanced && !stats.hidden)
  assert.equal(state.size, 1)
  assert.ok(!calls.includes('exclusions'))
})
