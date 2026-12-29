import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

test('首批后自动预查，可暂停续查，换批接管进度，取消后续查并遵守每分钟上限', async t => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
  const { window, document } = parseHTML(html)
  const byId = id => document.getElementById(id)
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  const scope = { addEventListener() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, { window: scope, document, Event: window.Event })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 })
  // Flush fetch/JSON promises between ticks. No real network, login or clock waits.
  async function advanceUntil(condition) {
    await flush()
    for (let i = 0; i < 140 && !condition(); i++) {
      t.mock.timers.tick(250)
      await flush()
    }
    assert.ok(condition(), byId('picker').textContent)
  }
  const song = id => ({
    id, name: '歌曲' + id, albumId: id, artist: '歌手' + id,
    artists: [{ id, name: '歌手' + id }],
  })
  const originals = Array.from({ length: 100 }, (_, i) => song(i + 1))
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const { id } = JSON.parse(options.body)
    calls.push({ method, id, time: Date.now() })
    if (method === 'tracks') return Response.json({ songs: originals, total: 100 })
    if (method === 'related') return Response.json({ playlists: [] })
    if (method === 'popular') return Response.json({ songs: [] })
    assert.equal(method, 'similar')
    return Response.json({ songs: [1, 2, 3, 4].map(n => song(1000 + id * 10 + n)) })
  })
  const lookups = () => calls.filter(c => c.method !== 'tracks')
  const similar = () => calls.filter(c => c.method === 'similar').map(c => c.id)
  const titles = () => [...byId('pickList').querySelectorAll('strong')].map(el => el.textContent)
  const { openDiscovery } = await import('../web/discover-view.mjs')
  const controller = new AbortController()
  await openDiscovery({
    source: { id: 500, name: '测试歌单', count: originals.length },
    cache: {}, signal: controller.signal, change() {}, changed() {}, expired: assert.fail,
  })
  byId('startDiscovery').click()
  await advanceUntil(() => !!byId('nextBatch'))
  const next = byId('nextBatch')
  const stop = byId('stopBatch')
  const scan = byId('scanProgress')
  const notice = byId('recNotice')
  const first = titles()
  assert.equal(first.length, 30)
  assert.equal(similar().length, 12)
  assert.match(byId('pickInfo').textContent, /相似歌曲已查 12 \/ 100 首原曲/)
  const background = byId('prefetchProgress')
  const pause = byId('prefetchToggle')
  await advanceUntil(() => background.value === 14)
  assert.ok(!byId('prefetchBox').hidden && !next.disabled && !byId('evaluate').disabled)
  assert.ok(!byId('recLimit').disabled && !byId('recAll').disabled)
  assert.ok(!byId('recFilters').querySelector('[data-exclude]').disabled)
  assert.equal(pause.textContent, '暂停预查')
  pause.click()
  await flush()
  assert.equal(pause.textContent, '继续预查')
  assert.match(byId('prefetchStatus').textContent, /预查已暂停/)
  t.mock.timers.tick(2000)
  await flush()
  assert.equal(similar().length, 14)
  pause.click()
  await advanceUntil(() => background.value === 15)
  assert.deepEqual(titles(), first)
  const pick = byId('pickList').querySelector('input')
  pick.checked = true
  pick.dispatchEvent(new window.Event('change', { bubbles: true }))

  next.click()
  await advanceUntil(() => scan.value === 16)
  assert.ok(byId('prefetchBox').hidden)
  assert.equal(scan.max, 100)
  assert.ok(!scan.hidden && !stop.hidden && next.disabled)
  assert.match(notice.textContent, /逐首查找相似歌曲 · 16 \/ 100 首原曲/)
  stop.click()
  await flush()
  assert.match(notice.textContent, /已取消查找.*已查 16 \/ 100 首.*续查/)
  assert.ok(scan.hidden && stop.hidden && !next.disabled)
  assert.equal(pause.textContent, '继续预查')
  assert.ok(!byId('prefetchBox').hidden)
  assert.deepEqual(titles(), first)
  assert.ok(pick.checked)
  assert.equal(byId('showPicked').textContent, '已选 1')

  next.click()
  await advanceUntil(() => notice.textContent.includes('等待查询额度'))
  assert.equal(lookups().length, 84)
  assert.equal(scan.value, similar().length)
  assert.deepEqual(titles(), first)
  const remaining = lookups()[0].time + 60000 - Date.now()
  assert.ok(remaining > 1)
  t.mock.timers.tick(remaining - 1)
  await flush()
  assert.equal(lookups().length, 84)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(lookups().length, 85)
  await advanceUntil(() => !next.disabled)
  assert.ok(scan.hidden && stop.hidden)
  assert.match(byId('pickInfo').textContent, /相似歌曲已查 100 \/ 100 首原曲 · 本批参考 30 首/)
  assert.match(notice.textContent, /第 2 批 · 30 首新推荐 · 参考 30 首原曲/)
  assert.deepEqual(similar().sort((a, b) => a - b), originals.map(s => s.id))
  const second = titles()
  assert.ok(second.every(title => !first.includes(title)))
  next.click()
  await advanceUntil(() => !next.disabled)
  assert.match(notice.textContent, /第 3 批 · 30 首新推荐/)
  assert.equal(new Set([...first, ...second, ...titles()]).size, 90)
  assert.equal(similar().length, 100)
  assert.equal(calls.filter(c => c.method === 'tracks').length, 1)
  byId('showPicked').click()
  assert.deepEqual(titles(), [first[0]])
  controller.abort()
})
