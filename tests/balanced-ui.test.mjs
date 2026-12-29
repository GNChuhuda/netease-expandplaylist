import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

async function setup(t) {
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
  return { byId, calls, cache, check, mode, ready }
}

test('均衡发现默认关闭，统计跟随实际查看的批次，切换不改当前批或已选', async t => {
  const { byId, calls, cache, check, mode, ready } = await setup(t)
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

test('两个比例可独立设定，拖动只预览，换批应用，回看显示当批目标和计数', async t => {
  const { byId, calls, cache, check, mode, ready } = await setup(t)
  const panel = byId('balanceTargets')
  const age = byId('recentPercent')
  const heat = byId('lowPercent')
  const reset = byId('resetRatios')
  assert.ok(panel.hidden)
  check(mode, true)
  assert.ok(!panel.hidden && reset.disabled)
  for (const slider of [age, heat]) {
    assert.equal(slider.value, '50')
    assert.equal(slider.getAttribute('step'), '5')
    assert.match(slider.getAttribute('aria-valuetext'), /自动/)
  }
  age.click() // Native range inputs may emit no change on a centered click.
  assert.equal(age.getAttribute('aria-valuetext'), '老歌 50%，新歌 50%')
  assert.match(heat.getAttribute('aria-valuetext'), /自动/)
  check(mode, false)
  assert.ok(panel.hidden)
  check(mode, true)
  assert.ok(!panel.hidden && !reset.disabled)
  assert.deepEqual(calls, [])
  byId('startDiscovery').click()
  assert.ok(age.disabled && heat.disabled && reset.disabled)
  await ready()
  const state = cache.discovery
  assert.deepEqual(state.balancePreferences, { recentPercent: 50, lowPercent: null })
  const stats = byId('balanceStats')
  const first = stats.textContent
  assert.match(first, /老歌 50% \/ 新歌 50% · 热度自动/)
  const targets = byId('batchTargets')
  const pick = byId('pickList').querySelector('input')
  check(pick, true)
  const queue = t.mock.method(state, 'queueSettings')
  for (const value of ['30', '60', '85']) {
    heat.value = value
    heat.dispatchEvent(new Event('input'))
    assert.equal(byId('lowPercentLeft').textContent, '热门 ' + (100 - value) + '%')
    assert.equal(byId('lowPercentRight').textContent, '低热度 ' + value + '%')
    assert.equal(state.preparedCount, 10)
  }
  assert.equal(queue.mock.callCount(), 0)
  heat.dispatchEvent(new Event('change'))
  heat.click() // A click following a change must not invalidate the queue twice.
  assert.equal(queue.mock.callCount(), 1)
  assert.equal(state.preparedCount, null)
  await ready()
  assert.equal(stats.textContent, first)
  assert.equal(byId('pickList').querySelector('input'), pick)
  await byId('nextBatch').onclick()
  assert.match(targets.textContent, /热门 15% \/ 低热度 85%/)
  await ready()
  await byId('nextBatch').onclick()
  assert.deepEqual(state.balancePreferences, { recentPercent: 50, lowPercent: 85 })
  byId('prevBatch').click()
  byId('prevBatch').click()
  assert.equal(stats.textContent, first)
  assert.equal(heat.value, '85')
  reset.click()
  assert.ok(reset.disabled)
  assert.match(age.getAttribute('aria-valuetext'), /自动/)
  assert.match(heat.getAttribute('aria-valuetext'), /自动/)
  assert.equal(heat.value, '50')
  byId('latestBatch').click()
  assert.match(targets.textContent, /低热度 85%/)
  await ready()
  await byId('nextBatch').onclick()
  assert.deepEqual(state.balancePreferences, { recentPercent: null, lowPercent: null })
  assert.match(targets.textContent, /年代自动 · 热度自动/)
  assert.equal(state.size, 1)
  assert.ok(!calls.includes('exclusions'))
})

test('手调到 0% 或 100% 保留精确数值，恢复自动后可用回车直接选 50%', async t => {
  const { byId, check, mode, ready, cache } = await setup(t)
  check(mode, true)
  const age = byId('recentPercent')
  const heat = byId('lowPercent')
  age.value = '0'
  age.onchange()
  heat.value = '100'
  heat.onchange()
  byId('startDiscovery').click()
  await ready()
  assert.deepEqual(cache.discovery.balancePreferences, { recentPercent: 0, lowPercent: 100 })
  assert.match(byId('batchTargets').textContent, /老歌 100% \/ 新歌 0% · 热门 0% \/ 低热度 100%/)
  byId('resetRatios').click()
  heat.onkeydown({ key: 'Enter', preventDefault() {} })
  await ready()
  await byId('nextBatch').onclick()
  assert.deepEqual(cache.discovery.balancePreferences, { recentPercent: null, lowPercent: 50 })
})
