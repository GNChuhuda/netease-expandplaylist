import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

// Browser controls and catalog responses are simulated in process. The real
// page handles switches, selection and previews. No write request is allowed.
test('额外扩展只影响新增，重用曲目、刷新两种预览并保留有效勾选', async t => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
  const { window, document } = parseHTML(html)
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
  const song = (id, albumId) => ({
    id, name: '曲目' + id, artist: '歌手', albumId,
    album: albumId === 1 ? '白昼' : '电影原声带 <em>海边</em>',
  })
  const calls = []
  let playlist
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const { id } = JSON.parse(options.body)
    calls.push(id ? method + '/' + id : method)
    const reply = data => Response.json(data, { headers: { 'X-Studio-Session': 'test' } })
    if (method === 'qr') return reply({ image: 'data:image/png;base64,AA==' })
    if (method === 'check') return reply({ code: 803, user: { id: 20, name: '演示' } })
    if (method === 'logout') return reply({})
    if (method === 'playlists') return reply({ playlists: [
      { id: 11, name: '甲', count: 2 }, { id: 12, name: '乙', count: 2 },
    ] })
    if (method === 'tracks') {
      playlist = id
      return reply({ total: 2, songs: [song(1, 1), song(2, 2)] })
    }
    if (method === 'album') return reply({
      songs: [song(id, id), song(10 + id, id)],
      album: {
        name: playlist === 12 ? (id === 1 ? '演唱会 Live' : '综艺第三期 Live') : song(id, id).album,
        artist: id === 2 ? '群星' : '歌手',
      },
    })
    assert.fail(method)
  })
  async function until(done) {
    for (let i = 0; i < 60 && !done(); i++) {
      await flush()
      t.mock.timers.tick(250)
    }
    assert.ok(done(), document.body.textContent.slice(-450))
  }
  const check = (input, value) => {
    input.checked = value
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  async function preview() {
    $('settingsForm').dispatchEvent(new Event('submit', { cancelable: true }))
    await until(() => $('tracks'))
    const titles = [...$('tracks').querySelectorAll('strong')].map(el => el.textContent)
    const notice = $('content').querySelector('.album-skipped')
    $('actions').firstElementChild.click()
    return { titles, notice }
  }
  await import('../web/studio.mjs')
  await until(() => document.querySelector('.playlist'))
  const inputs = [...$('albumTypes').querySelectorAll('input')]
  assert.deepEqual(inputs.map(input => input.value).sort(), ['live', 'ost', 'variety', 'various'])
  assert.ok(inputs.every(input => !input.checked))
  const type = key => inputs.find(input => input.value === key)
  const mode = name => document.querySelector('[data-mode="' + name + '"]').click()
  const titles = ['曲目1', '曲目2', '曲目11', '曲目12']
  const ready = () => until(() => $('pickAll') && !$('albumTypes').disabled)
  document.querySelector('.playlist').click()
  const initial = await preview()
  assert.deepEqual(initial.titles, titles.slice(0, 3))
  assert.match(initial.notice.textContent, /已跳过 1 张/)
  assert.match(initial.notice.textContent, /OST 原声带/)
  assert.doesNotMatch(initial.notice.textContent, /群星专辑/)
  assert.equal(initial.notice.querySelector('em'), null)
  const baseline = [...calls]
  check(type('various'), true)
  assert.deepEqual((await preview()).titles, titles.slice(0, 3))
  check(type('ost'), true)
  assert.deepEqual((await preview()).titles, titles)
  mode('custom')
  await ready()
  check($('pickAll'), true)
  assert.equal($('pickTotal').textContent, '已选 4 首')
  $('pickTabs').querySelector('[data-kind=added]').click()
  $('pickQuery').value = '曲目'
  $('pickQuery').dispatchEvent(new Event('input'))
  check(type('ost'), false)
  assert.equal($('preview').disabled, true)
  await ready()
  assert.equal($('pickQuery').value, '曲目')
  assert.equal($('pickList').children.length, 1)
  assert.equal($('pickTotal').textContent, '已选 3 首')
  assert.match($('pickBody').textContent, /已取消 1 首/)
  const custom = await preview()
  assert.deepEqual(custom.titles, titles.slice(0, 3))
  assert.match(custom.notice.textContent, /继续选歌/)
  check(type('ost'), true)
  await ready()
  assert.equal($('pickList').children.length, 2)
  assert.equal($('pickTotal').textContent, '已选 3 首')
  check($('pickList').querySelectorAll('input')[1], true)
  assert.deepEqual((await preview()).titles, titles)
  mode('full')
  assert.deepEqual((await preview()).titles, titles)
  // A change made outside the custom picker must also invalidate its snapshot.
  check(type('ost'), false)
  assert.deepEqual((await preview()).titles, titles.slice(0, 3))
  mode('custom')
  await ready()
  assert.deepEqual((await preview()).titles, titles.slice(0, 3))
  $('switchPlaylist').click()
  check(type('ost'), true)
  document.querySelector('.playlist').click()
  await ready()
  assert.equal($('pickTotal').textContent, '已选 3 首')
  $('pickClear').click()
  check($('pickList').querySelectorAll('input')[1], true)
  assert.deepEqual((await preview()).titles, ['曲目12'])
  check(type('ost'), false)
  await ready()
  assert.equal($('pickTotal').textContent, '已选 0 首')
  assert.equal($('preview').disabled, true)
  check(type('ost'), true)
  await ready()
  assert.equal($('pickTotal').textContent, '已选 0 首')
  mode('discover')
  assert.equal($('albumTypes').hidden, true)
  mode('full')
  assert.equal($('albumTypes').hidden, false)
  assert.deepEqual(calls, baseline)
  document.querySelectorAll('.playlist')[1].click()
  const second = await preview()
  assert.deepEqual(second.titles, titles.slice(0, 2))
  assert.match(second.notice.textContent, /已跳过 2 张/)
  assert.match(second.notice.textContent, /综艺专辑/)
  assert.match(second.notice.textContent, /Live 现场/)
  check(type('live'), true)
  assert.deepEqual((await preview()).titles, titles.slice(0, 3))
  check(type('variety'), true)
  assert.deepEqual((await preview()).titles, titles)
  assert.ok(calls.includes('tracks/12'))
  assert.equal(calls.filter(call => call === 'album/1').length, 2)
  assert.ok(!calls.some(call => /^(create|add|exclusions)/.test(call)))
  $('profile').click()
  $('actions').lastElementChild.click()
  await until(() => calls.includes('logout'))
  assert.ok(inputs.every(input => !input.checked))
})
