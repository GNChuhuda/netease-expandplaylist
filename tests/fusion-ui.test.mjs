import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

// Exercise the actual browser entry point. Every response, including the
// login handshake and explicit confirmation, stays inside this test process.
test('歌单融合从真实页面入口选择、预览、设定偏好和确认创建', async t => {
  const { window, document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  const $ = id => document.getElementById(id)
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  $('settingsForm').reset = () => {}
  $('name').setCustomValidity = () => {}
  $('modal').showModal = () => { $('modal').open = true }
  $('modal').close = () => { $('modal').open = false }
  const scope = { addEventListener() {}, scrollTo() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, {
    window: scope, document, Event: window.Event, location: { hash: '' },
    Image: class { constructor() { return document.createElement('img') } },
    FormData: class { get() { return '10' } },
  })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 })
  const music = { 11: [1, 2, 3, 5], 22: [2, 3, 4], 33: [2, 5, 6], 44: [8], 55: [] }
  const playlists = ['北海 <em>原曲</em>', '西风', '秋雨', '清晨', '空歌单'].map((name, i) => {
    const id = (i + 1) * 11
    return { id, name, count: music[id].length, owned: i !== 1 }
  })
  const song = id => ({
    id, name: id === 1 ? '原曲 (伴奏)' : '曲目' + id,
    albumId: id + 1000, artist: '歌手' + id, artists: [{ id: id + 5000 }],
  })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const body = JSON.parse(options.body)
    calls.push({ method, body })
    const reply = value => Response.json(value, { headers: { 'X-Studio-Session': 'test' } })
    if (method === 'qr') return reply({ image: 'data:image/png;base64,AA==' })
    if (method === 'check') return reply({ code: 803, user: { id: 100, name: '演示' } })
    if (method === 'playlists') return reply({ playlists })
    if (method === 'tracks') return reply({ songs: music[body.id].map(song), total: music[body.id].length })
    if (method === 'create') return reply({ id: 999 })
    if (method === 'add' || method === 'logout') return reply({})
    if (method === 'similar') return reply({ songs: [song(100 + body.id)] })
    if (method === 'related') return reply({ playlists: [] })
    if (method === 'popular') return reply({ songs: [] })
    assert.fail(method)
  })
  const reads = () => calls.filter(row => row.method === 'tracks').map(row => row.body.id)
  const writes = () => calls.filter(row => ['create', 'add'].includes(row.method))
  const mode = key => document.querySelector('[data-mode="' + key + '"]').click()
  const action = key => $('fusionActions').querySelector('[data-action="' + key + '"]').click()
  const item = id => $('playlists').querySelector('[data-id="' + id + '"]')
  const selected = () => [...$('fusionSources').querySelectorAll('strong')].map(node => node.textContent)
  const submit = () => $('settingsForm').dispatchEvent(new Event('submit', { cancelable: true }))
  const input = (el, value) => {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  async function until(done) {
    for (let i = 0; i < 120 && !done(); i++) {
      await flush()
      t.mock.timers.tick(250)
    }
    assert.ok(done(), $('modalTitle').textContent + ' ' + $('picker').textContent.slice(-320))
  }
  async function preview() {
    submit()
    await until(() => $('tracks'))
    return [...$('tracks').querySelectorAll('strong')].map(el => el.textContent)
  }
  const back = () => $('actions').firstElementChild.click()
  await import('../web/studio.mjs')
  await until(() => item(11))
  mode('fusion')
  assert.ok($('albumTypes').hidden)
  assert.ok($('preview').disabled)
  item(55).click()
  assert.deepEqual(selected(), [])
  item(11).click()
  submit()
  assert.ok($('preview').disabled)
  input($('search'), '西风')
  item(22).click()
  input($('search'), '')
  assert.equal(item(11).getAttribute('aria-pressed'), 'true')
  assert.equal(item(22).getAttribute('aria-pressed'), 'true')
  item(33).click()
  assert.deepEqual(selected(), playlists.slice(0, 3).map(p => p.name))
  assert.equal($('fusionSources').querySelector('em'), null)
  assert.deepEqual(reads(), [])
  assert.deepEqual(await preview(), ['原曲 (伴奏)', '曲目2', '曲目3', '曲目5', '曲目4', '曲目6'])
  assert.ok($('songFilters').hidden)
  assert.equal($('content').querySelector('em'), null)
  assert.deepEqual(reads(), [11, 22, 33])
  back()
  action('intersection')
  assert.deepEqual(await preview(), ['曲目2'])
  back()
  action('difference')
  assert.deepEqual(await preview(), ['原曲 (伴奏)'])
  back()
  input($('name'), '差集测试')
  $('fusionSources').querySelector('[data-first="1"]').click()
  assert.equal(selected()[0], '西风')
  assert.deepEqual(await preview(), ['曲目4'])
  assert.deepEqual(writes(), [])
  assert.equal($('actions').lastElementChild.textContent, '确认创建')
  $('actions').lastElementChild.click()
  await until(() => $('modalTitle').textContent === '歌单已创建')
  assert.deepEqual(writes(), [
    { method: 'create', body: { name: '差集测试', privacy: 10 } },
    { method: 'add', body: { id: 999, ids: [4] } },
  ])
  $('actions').lastElementChild.click()
  $('fusionClear').click()
  assert.deepEqual(selected(), [])
  assert.ok($('preview').disabled)
  assert.equal(item(22).getAttribute('aria-pressed'), 'false')
  action('intersection')
  item(11).click()
  item(44).click()
  submit()
  await until(() => $('modalTitle').textContent === '没有可加入的歌曲')
  assert.equal($('actions').children.length, 1)
  assert.doesNotMatch($('actions').textContent, /确认创建/)
  back()
  assert.equal(writes().length, 2)
  mode('full')
  assert.ok($('fusionControls').hidden)
  mode('fusion')
  assert.deepEqual(selected(), [])

  // Choosing playlists, adjusting weights and opening preferences must not
  // issue any extra track, account history or recommendation requests.
  const before = calls.length
  item(11).click()
  item(22).click()
  action('mix')
  assert.equal($('fusionWeight0'), null)
  const context = () => [...$('picker').querySelectorAll('.fusion-context li')].map(el => el.textContent)
  submit()
  // Let the production lazy import settle before advancing the mock clock.
  await import('../web/discover-view.mjs')
  await until(() => $('startDiscovery'))
  assert.deepEqual(context(), ['北海 <em>原曲</em> · 50%', '西风 · 50%'])
  assert.equal($('picker').querySelector('.fusion-context em'), null)
  $('switchPlaylist').click()
  action('weighted')
  input($('fusionWeight0'), '70')
  assert.equal($('fusionWeight1').value, '30')
  assert.equal($('fusionWeight0').getAttribute('aria-valuetext'), '70%')
  item(33).click()
  const outputs = () => [...$('fusionSources').querySelectorAll('output')].map(node => node.textContent)
  assert.deepEqual(outputs(), ['46.7%', '20.0%', '33.3%'])
  input($('fusionWeight2'), '60')
  assert.deepEqual(outputs(), ['28.0%', '12.0%', '60.0%'])
  $('fusionSources').querySelector('[data-remove="2"]').click()
  input($('fusionWeight1'), '25')
  assert.deepEqual(outputs(), ['75%', '25%'])
  assert.equal($('previewLabel').textContent, '设置推荐偏好')
  submit()
  await until(() => $('startDiscovery'))
  assert.ok($('fusionControls').hidden)
  assert.deepEqual(context(), ['北海 <em>原曲</em> · 75%', '西风 · 25%'])
  $('switchPlaylist').click()
  assert.deepEqual(outputs(), ['75%', '25%'])
  submit()
  await until(() => $('startDiscovery'))
  input($('exploration'), '80')
  const precise = $('recProfile').querySelector('[data-profile="precise"]')
  precise.click()
  assert.equal(precise.getAttribute('aria-pressed'), 'true')
  assert.equal(calls.length, before)
  $('startDiscovery').click()
  await until(() => $('pickList')?.querySelector('input'))
  assert.deepEqual(calls.slice(before).filter(row => row.method === 'tracks').map(row => row.body.id), [11, 22])
  assert.ok(calls.slice(before).some(row => row.method === 'similar'))
  assert.ok(!calls.some(row => ['album', 'exclusions'].includes(row.method)))
  const first = $('pickList').querySelector('input')
  first.checked = true
  first.dispatchEvent(new Event('change', { bubbles: true }))
  const titles = await preview()
  assert.equal(titles.length, 1)
  assert.match(titles[0], /^曲目10[1-5]$/)
  back()
  assert.equal(writes().length, 2)
  $('profile').click()
  $('actions').lastElementChild.click()
  await until(() => calls.some(row => row.method === 'logout'))
  assert.deepEqual(selected(), [])
  assert.equal($('playlists').children.length, 0)
})
