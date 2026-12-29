import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

test('预查中断可续查，第二批自动备好第三批，离开时停止在途请求', async t => {
  const { window, document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  const byId = id => document.getElementById(id)
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  const scope = { addEventListener() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, { window: scope, document, Event: window.Event })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 })
  async function until(check) {
    for (let i = 0; i < 80 && !check(); i++) {
      t.mock.timers.tick(250)
      await flush()
    }
    assert.ok(check())
  }
  const song = id => ({
    id, name: '歌曲' + id, albumId: id, artists: [{ id, name: '歌手' + id }],
  })
  const originals = Array.from({ length: 24 }, (_, i) => song(i + 1))
  const calls = []
  const successful = []
  let interrupt
  let stalled
  const late = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const { id } = JSON.parse(options.body)
    calls.push(method)
    if (method === 'tracks') return Response.json({ songs: originals, total: 24 })
    if (method === 'related') return Response.json({ playlists: [] })
    if (method === 'popular') return Response.json({ songs: [] })
    assert.equal(method, 'similar')
    if (interrupt === 'offline') throw new TypeError('offline')
    if (interrupt === 'stall') {
      stalled = options.signal
      await late.promise
    }
    successful.push(id)
    return Response.json({ songs: Array.from({ length: 5 }, (_, n) => song(id * 100 + n)) })
  })
  const { openDiscovery } = await import('../web/discover-view.mjs')
  async function open(id) {
    const controller = new AbortController()
    const cache = {}
    byId('picker').replaceChildren()
    await openDiscovery({
      source: { id, name: '样本', count: 24 }, cache, signal: controller.signal,
      change() {}, changed() {}, expired: assert.fail,
    })
    byId('startDiscovery').click()
    await until(() => !!byId('nextBatch'))
    return { state: cache.discovery, controller }
  }
  const { state, controller } = await open(301)
  const rows = () => [...byId('pickList').querySelectorAll('strong')].map(el => el.textContent)
  const first = rows()
  const pick = byId('pickList').querySelector('input')
  pick.checked = true
  pick.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => successful.length === 16)
  interrupt = 'offline'
  await until(() => byId('prefetchStatus').textContent.includes('中断'))
  const interrupted = calls.length
  t.mock.timers.tick(10000)
  await flush()
  assert.equal(calls.length, interrupted)
  assert.equal(state.loading, false)
  assert.deepEqual(rows(), first)
  await byId('nextBatch').onclick()
  assert.match(byId('recNotice').textContent, /保留当前/)
  assert.ok(pick.checked && pick === byId('pickList').querySelector('input'))
  assert.deepEqual(rows(), first)
  interrupt = null
  byId('prefetchToggle').click()
  await until(() => byId('prefetchStatus').textContent.includes('下一批已备好'))
  assert.equal(state.preparedCount, 30)
  assert.equal(successful.length, 24)
  assert.equal(new Set(successful).size, 24)
  assert.equal(state.number, 1)
  assert.equal(state.size, 1)
  assert.deepEqual(rows(), first)
  assert.equal(pick, byId('pickList').querySelector('input'))
  assert.ok(pick.checked && !byId('nextBatch').disabled)
  const ready = calls.length
  await byId('nextBatch').onclick()
  assert.equal(calls.length, ready)
  assert.equal(state.number, 2)
  assert.ok(rows().every(title => !first.includes(title)))
  const second = rows()
  assert.equal(state.preparedCount, null)
  await until(() => state.preparedCount === 30)
  assert.match(byId('prefetchStatus').textContent, /下一批已备好 · 30 首/)
  assert.deepEqual(rows(), second)
  assert.equal(state.number, 2)
  const more = byId('pickList').querySelector('input')
  more.checked = true
  more.dispatchEvent(new window.Event('change', { bubbles: true }))
  assert.equal(state.preparedCount, 30)
  await byId('nextBatch').onclick()
  assert.equal(state.number, 3)
  assert.equal(state.size, 2)
  const third = rows()
  assert.equal(new Set([...first, ...second, ...third]).size, 90)
  assert.equal(calls.length, ready)
  await until(() => state.preparedCount === 30)
  const thirdPick = byId('pickList').querySelector('input')
  thirdPick.checked = true
  thirdPick.dispatchEvent(new window.Event('change', { bubbles: true }))
  byId('recLimit').value = '10'
  byId('recLimit').onchange()
  assert.equal(state.preparedCount, null)
  await until(() => state.preparedCount === 10)
  assert.deepEqual(rows(), third)
  byId('exploration').value = '90'
  byId('exploration').oninput()
  byId('exploration').onchange()
  assert.doesNotMatch(byId('prefetchStatus').textContent, /已备好/)
  await until(() => byId('prefetchStatus').textContent.includes('已备好 · 10 首'))
  assert.deepEqual(rows(), third)
  assert.ok(thirdPick.checked && thirdPick === byId('pickList').querySelector('input'))
  assert.equal(byId('showPicked').textContent, '已选 3')
  await byId('nextBatch').onclick()
  assert.equal(state.number, 4)
  assert.equal(rows().length, 10)
  assert.equal(new Set([...first, ...second, ...third, ...rows()]).size, 100)
  assert.equal(byId('showPicked').textContent, '已选 3')
  await until(() => state.preparedCount === 10)
  assert.ok(!calls.includes('exclusions'))
  controller.abort()
  assert.equal(state.preparedCount, null)

  const another = await open(302)
  interrupt = 'stall'
  await until(() => !!stalled)
  const before = calls.length
  another.controller.abort()
  assert.ok(stalled.aborted)
  late.resolve()
  await flush()
  t.mock.timers.tick(20000)
  await flush()
  assert.equal(calls.length, before)
  assert.equal(another.state.data.seedCount, 12)
})
