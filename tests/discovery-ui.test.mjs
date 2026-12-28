import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

// Run the real page and both dialogs against deterministic fake metadata.
// No real credentials, network, audio or playlist writes are involved.
test('从登录页到智能推荐、评估、两种预览和退出，勾选跨批保留', async t => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
  const { window, document } = parseHTML(html)
  const byId = id => document.getElementById(id)
  const modal = byId('modal')
  modal.showModal = () => { modal.open = true }
  modal.close = () => { modal.open = false }
  byId('settingsForm').reset = () => {}
  byId('name').setCustomValidity = () => {}
  window.HTMLElement.prototype.scrollIntoView = () => {}
  // linkedom only implements the select getter.
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  const scope = { scrollTo() {}, addEventListener() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, {
    window: scope, document, location: { hash: '#expand' }, Event: window.Event,
    Image: class {}, FormData: class { get() { return '10' } },
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  function song(id) {
    return { id, name: '曲目' + id, albumId: 1000 + id, album: '专辑' + id,
      artist: '歌手' + id, artists: [{ id, name: '歌手' + id }] }
  }
  const originals = [1, 2, 3, 4, 5].map(song)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const { id } = JSON.parse(options.body)
    calls.push(method)
    const results = {
      qr: { image: 'data:image/png;base64,AA==' },
      check: { code: 803, user: { id: 55, name: '样例' } },
      playlists: { playlists: [{ id: 99, count: 5, name: '样例歌单' }] },
      tracks: { songs: originals, total: 5 },
      similar: { songs: [song(3), ...Array.from({ length: 10 }, (_, i) => song(100 * id + i))] },
      related: { playlists: [] }, popular: { songs: [] }, logout: {},
    }
    assert.ok(method in results, '意外请求 ' + method)
    return Response.json(results[method], { headers: { 'X-Studio-Session': 'fake' } })
  })
  const runRequests = async () => {
    for (let i = 0; i < 27; i++) {
      await flush()
      t.mock.timers.tick(250)
    }
    await flush()
  }
  await import('../web/studio.mjs')
  await import('../web/discover-view.mjs')
  await flush()
  t.mock.timers.tick(2500)
  await flush()
  document.querySelector('[data-mode="discover"]').click()
  assert.ok(byId('playlists').querySelector('[data-index]'), byId('playlists').textContent)
  byId('playlists').querySelector('[data-index]').click()
  await runRequests()
  assert.ok(byId('pickList'), [byId('picker').textContent, byId('modeHint').textContent, calls].join(' '))
  assert.equal(byId('pickList').children.length, 30)
  assert.ok(byId('preview').disabled)
  const initial = byId('pickList').querySelector('strong').textContent
  const box = byId('pickList').querySelector('input')
  box.checked = true
  box.dispatchEvent(new window.Event('change', { bubbles: true }))
  assert.equal(byId('preview').disabled, false)
  byId('nextBatch').click()
  assert.doesNotMatch(byId('pickList').textContent, new RegExp(initial + '歌手'))
  byId('showPicked').click()
  assert.equal(byId('pickList').querySelector('strong').textContent, initial)
  byId('evaluate').click()
  byId('actions').lastElementChild.click()
  await runRequests()
  assert.equal(byId('modalTitle').textContent, '推荐评估')
  assert.match(byId('content').textContent, /找回了 1 首/)
  byId('close').click()
  for (const keep of [false, true]) {
    const include = document.querySelector('.rec-include input')
    include.checked = keep
    include.dispatchEvent(new window.Event('change'))
    byId('settingsForm').onsubmit({ preventDefault() {} })
    assert.equal(byId('modalTitle').textContent, '推荐歌单预览')
    assert.equal(byId('tracks').children.length, keep ? 6 : 1)
    byId('close').click()
  }
  assert.ok(!calls.includes('create') && !calls.includes('add'))
  document.querySelector('[data-mode="full"]').click()
  assert.equal(document.querySelector('.rec-include'), null)
  assert.equal(byId('previewLabel').textContent, '预览扩展结果')
  byId('profile').click()
  byId('actions').lastElementChild.click()
  await flush()
  assert.equal(byId('picker').children.length, 0)
  assert.equal(byId('welcome').hidden, false)
  assert.equal(calls.at(-1), 'logout')
})
