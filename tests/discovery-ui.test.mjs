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
  const events = {}
  const scope = { scrollTo() {}, addEventListener(type, fn) { events[type] = fn } }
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
  const scopes = []
  let excludedId
  const publicOffsets = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const { id, publicOnly, offset, limit } = JSON.parse(options.body)
    calls.push(method)
    // The fifth seed has an additional public playlist, discovered while
    // browsing batch two, before changing the filters or the batch size.
    if (method === 'related' && id === 4) return Response.json({ playlists: [{ id: 800 }] })
    if (method === 'tracks' && publicOnly) {
      assert.equal(id, 800)
      publicOffsets.push(offset)
      const songs = Array.from({ length: limit }, (_, i) => song(900 + offset + i))
      return Response.json({ songs, total: 200, nextOffset: offset + songs.length })
    }
    if (method === 'exclusions') {
      const { scope } = JSON.parse(options.body)
      scopes.push(scope)
      assert.deepEqual(JSON.parse(options.body), { scope })
      assert.equal(options.credentials, 'omit')
      if (scope === 'albums') return Response.json({ message: '无法读取' }, { status: 502 })
      return Response.json({
        songIds: scope === 'listening' ? [excludedId] : [204],
        artistIds: scope === 'listening' ? [excludedId, 202] : [],
        albumIds: [], partial: scope === 'listening',
      })
    }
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
  await flush()
  assert.ok(byId('preview').disabled)
  assert.ok(!calls.includes('tracks'))
  assert.equal(byId('pickList'), null)
  byId('startDiscovery').click()
  await runRequests()
  assert.ok(byId('pickList'), [byId('picker').textContent, byId('modeHint').textContent, calls].join(' '))
  assert.equal(byId('pickList').children.length, 30)
  assert.ok(byId('preview').disabled)
  const visible = () => [...byId('pickList').querySelectorAll('strong')].map(el => el.textContent)
  function setPicked(box, checked) {
    box.checked = checked
    box.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  function previewTitles() {
    assert.ok(!byId('preview').disabled)
    byId('settingsForm').onsubmit({ preventDefault() {} })
    assert.equal(byId('modalTitle').textContent, '推荐歌单预览')
    const titles = [...byId('tracks').querySelectorAll('strong')].map(el => el.textContent)
    byId('close').click()
    return titles
  }
  const firstBatch = visible()
  const displayed = new Set(firstBatch)
  const initial = firstBatch[0]
  setPicked(byId('pickList').querySelector('input'), true)
  for (const choice of ['song', '0']) {
    byId('pickList').querySelector('.rec-hide').click()
    assert.equal(byId('modalTitle').textContent, '听过了')
    byId('recHideChoices').querySelector('[data-choice="' + choice + '"]').click()
    assert.equal(modal.open, false)
    assert.equal(byId('recManual').hidden, false)
    assert.ok(!visible().includes(initial))
    for (const name of visible()) displayed.add(name)
    byId('showPicked').click()
    assert.deepEqual(visible(), [initial])
    assert.deepEqual(previewTitles(), [initial])
    byId('showBatch').click()
    byId('clearManual').click()
    assert.deepEqual(visible(), firstBatch)
  }
  assert.deepEqual(scopes, [])
  assert.equal(byId('preview').disabled, false)
  byId('nextBatch').click()
  assert.ok(byId('preview').disabled && byId('evaluate').disabled)
  assert.equal(byId('stopBatch').hidden, false)
  byId('stopBatch').click()
  await runRequests()
  assert.deepEqual(visible(), firstBatch)
  assert.match(byId('recNotice').textContent, /已取消/)
  byId('nextBatch').click()
  await runRequests()
  assert.equal(displayed.size, 31) // one extra song appeared while a manual exclusion was on
  assert.ok(visible().every(name => !displayed.has(name)))
  assert.equal(visible().length, 50 - displayed.size)
  assert.deepEqual(publicOffsets, [0])
  assert.match(byId('prefetchStatus').textContent, /下一批已备好/)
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
    assert.deepEqual(previewTitles(), keep ? [...originals.map(row => row.name), initial] : [initial])
  }
  assert.ok(!calls.includes('create') && !calls.includes('add'))
  assert.deepEqual(scopes, [])
  const control = key => document.querySelector('[data-exclude="' + key + '"]')
  const filter = (key, value) => {
    const input = control(key)
    input.checked = value
    return input.onchange()
  }
  excludedId = Number(initial.slice(2))
  const selectedRow = byId('pickList').firstElementChild
  const loading = filter('heard', true)
  assert.ok(byId('preview').disabled)
  await loading
  assert.equal(byId('showPicked').textContent, '已选 1')
  assert.ok(!byId('preview').disabled)
  assert.match(byId('recCoverage').textContent, /部分记录/)
  assert.match(byId('recPolicy').textContent, /下一批生效/)
  assert.equal(byId('pickList').firstElementChild, selectedRow)
  assert.deepEqual(visible(), [initial])
  await filter('artists', true)
  await filter('likes', true)
  await filter('albums', true)
  assert.ok(!control('albums').checked)
  assert.match(byId('recCoverage').textContent, /未更改/)
  assert.ok(control('likes').checked && control('artists').checked && control('heard').checked)
  assert.deepEqual(scopes, ['listening', 'likes', 'albums'])
  assert.equal(byId('pickList').firstElementChild, selectedRow)
  byId('showBatch').click()
  assert.ok(visible().every(name => !displayed.has(name)))
  assert.equal(visible().length, 50 - displayed.size)
  byId('firstBatch').click()
  assert.equal(byId('showPicked').textContent, '已选 1')
  assert.doesNotMatch(byId('recNotice').textContent, /已取消勾选/)
  assert.equal(visible().length, 30)
  assert.ok(!visible().includes(initial))
  assert.ok(previewTitles().includes(initial))
  byId('showPicked').click()
  assert.deepEqual(visible(), [initial])
  setPicked(byId('pickList').querySelector('input'), false)
  assert.equal(byId('showPicked').textContent, '已选 0')
  assert.ok(byId('preview').disabled)
  byId('showBatch').click()
  assert.ok(byId('recLimit').querySelector('option[value="100"]'))
  byId('recLimit').value = '100'
  byId('recLimit').onchange()
  const current = visible()
  assert.equal(current.length, 30)
  await runRequests()
  assert.deepEqual(visible(), current)
  assert.match(byId('prefetchStatus').textContent, /下一批已备好 · 97 首/)
  const beforeClick = calls.length
  await byId('nextBatch').onclick()
  assert.equal(calls.length, beforeClick)
  assert.equal(visible().length, 97)
  assert.ok(visible().every(name => !current.includes(name)))
  assert.equal(visible().filter(name => Number(name.slice(2)) >= 900).length, 80)
  byId('firstBatch').click()
  assert.equal(visible().length, 100)
  byId('recAll').checked = true
  byId('recAll').onchange()
  byId('nextBatch').click()
  await runRequests()
  assert.equal(visible().length, 100)
  byId('recAll').checked = true
  byId('recAll').onchange()
  assert.equal(byId('showPicked').textContent, '已选 200')
  const hidden = visible()[0]
  byId('pickList').querySelector('.rec-hide').click()
  byId('recHideChoices').querySelector('[data-choice="song"]').click()
  assert.ok(!visible().includes(hidden))
  assert.equal(byId('showPicked').textContent, '已选 200')
  byId('showPicked').click()
  const index = visible().indexOf(hidden)
  assert.ok(index >= 0)
  setPicked(byId('pickList').querySelectorAll('input')[index], false)
  assert.ok(!visible().includes(hidden))
  assert.equal(byId('showPicked').textContent, '已选 199')
  assert.deepEqual(scopes, ['listening', 'likes', 'albums'])
  location.hash = '#history'
  events.hashchange()
  assert.equal(byId('recFilters'), null)
  location.hash = '#expand'
  events.hashchange()
  byId('playlists').querySelector('[data-index]').click()
  await flush()
  assert.equal(byId('recCoverage').textContent, '')
  assert.equal(byId('recManual').hidden, true)
  assert.ok(!control('likes').checked)
  document.querySelector('[data-mode="full"]').click()
  document.querySelector('[data-mode="discover"]').click()
  await flush()
  assert.ok(!control('likes').checked && !control('artists').checked && !control('heard').checked)
  assert.equal(byId('recCoverage').textContent, '')
  assert.equal(scopes.length, 3)
  const afterReturn = calls.length
  await runRequests()
  assert.ok(byId('preview').disabled && byId('startDiscovery'))
  assert.equal(calls.length, afterReturn)
  byId('startDiscovery').click()
  await flush()
  assert.equal(byId('showPicked').textContent, '已选 199')
  assert.ok(!byId('preview').disabled)
  assert.equal(scopes.length, 3)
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
