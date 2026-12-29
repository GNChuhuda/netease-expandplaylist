import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'

const song = id => ({ id, name: '歌曲' + id, albumId: id, artists: [{ id: id === 104 ? 1 : id }] })
const catalog = {
  listening: { songIds: [101], artistIds: [102], albumIds: [], partial: false },
  likes: { songIds: [103], artistIds: [], albumIds: [], partial: false },
  albums: { songIds: [], artistIds: [], albumIds: [105, 106, 115], partial: false },
  tracks: { songs: [song(1)], total: 1 },
  similar: { songs: Array.from({ length: 25 }, (_, i) => song(101 + i)) },
  related: { playlists: [] }, popular: { songs: [] },
}

async function setup(t, intercept) {
  const { window, document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  const scope = { addEventListener() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, { window: scope, document, Event: window.Event })
  const byId = id => document.getElementById(id)
  const filter = key => document.querySelector('[data-exclude="' + key + '"]')
  function check(input, checked = true) {
    input.checked = checked
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 })
  async function until(done) {
    for (let i = 0; i < 40 && !done(); i++) {
      t.mock.timers.tick(250)
      await flush()
    }
    assert.ok(done())
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.slice(5)
    const key = method === 'exclusions' ? JSON.parse(options.body).scope : method
    calls.push(key)
    return intercept?.(key, options.signal) ?? Response.json(catalog[key])
  })
  const { openDiscovery } = await import('../web/discover-view.mjs')
  const controller = new AbortController()
  t.after(() => controller.abort())
  const cache = {}
  await openDiscovery({
    source: { id: 301, name: '样本', count: 1 }, cache, signal: controller.signal,
    change: assert.fail, changed() {}, expired: assert.fail,
  })
  return { byId, filter, check, until, calls, cache, controller }
}

test('七种偏好有就地说明，切换模式只更新下批，历史标签与选择不会被覆盖', async t => {
  const { byId, calls, cache, until, check } = await setup(t)
  const profile = key => document.querySelector('[data-profile="' + key + '"]')
  const options = {
    precise: /多首原曲/, deep: /陌生歌手/, gems: /非热门/, nostalgia: /十年/,
    surprise: /曲风/, default: /相似度/, ost: /原声/,
  }
  for (const [key, pattern] of Object.entries(options)) {
    profile(key).click()
    assert.equal(profile(key).getAttribute('aria-pressed'), 'true')
    assert.match(byId('profileHint').textContent, pattern)
  }
  byId('recLimit').value = '10'
  assert.deepEqual(calls, [])
  byId('startDiscovery').click()
  await until(() => cache.discovery?.preparedCount === 10)
  const state = cache.discovery
  const before = state.batch.map(s => s.id)
  check(byId('pickList').querySelector('input'))
  assert.equal(state.profile, 'ost')
  profile('nostalgia').click()
  assert.equal(state.profile, 'ost')
  assert.match(byId('pickInfo').textContent, /原声探索/)
  assert.deepEqual(state.batch.map(s => s.id), before)
  await until(() => state.preparedCount === 10)
  await byId('nextBatch').onclick()
  assert.equal(state.profile, 'nostalgia')
  assert.match(byId('pickInfo').textContent, /怀旧时光/)
  assert.equal(state.size, 1)
  byId('prevBatch').click()
  assert.equal(state.profile, 'ost')
  assert.deepEqual(state.batch.map(s => s.id), before)
  assert.ok(!calls.some(c => ['listening', 'likes', 'albums'].includes(c)))
})

test('开始前不请求，先读取已选范围再推荐，首批和预生成的下一批按过滤条件补满', async t => {
  const { byId, filter, check, until, calls, cache } = await setup(t)
  assert.match(byId('startDiscovery').textContent, /开始智能推荐/)
  for (const key of ['heard', 'artists', 'likes', 'albums']) assert.ok(!filter(key).checked)
  byId('recLimit').value = '10'
  byId('recLimit').dispatchEvent(new Event('change', { bubbles: true }))
  check(byId('onlyNewArtists'))
  for (const key of ['heard', 'artists', 'likes']) check(filter(key))
  t.mock.timers.tick(1000)
  await flush()
  assert.deepEqual(calls, [])
  byId('startDiscovery').click()
  await until(() => cache.discovery?.preparedCount === 10)
  assert.deepEqual(calls.slice(0, 2).sort(), ['likes', 'listening'])
  assert.equal(calls[2], 'tracks')
  assert.equal(calls.filter(key => key === 'listening').length, 1)
  assert.ok(!calls.includes('albums'))
  const rows = () => [...byId('pickList').querySelectorAll('strong')].map(el => el.textContent)
  const titles = start => Array.from({ length: 10 }, (_, i) => song(start + i).name)
  assert.deepEqual(rows(), titles(105))
  const boxes = [...byId('pickList').querySelectorAll('input')]
  check(boxes[0])
  check(boxes[2])
  check(filter('albums'))
  assert.ok(byId('nextBatch').disabled && byId('prefetchBox').hidden)
  assert.equal(cache.discovery.number, 1)
  await flush()
  assert.equal(cache.discovery.preparedCount, null)
  assert.equal(byId('showPicked').textContent, '已选 2')
  check(boxes[1]) // Even a song blocked by the pending filter can still be picked.
  await until(() => cache.discovery.preparedCount === 10)
  assert.deepEqual(rows(), titles(105))
  assert.ok([...byId('pickList').querySelectorAll('input')].every((el, i) => el === boxes[i]))
  assert.equal(byId('showPicked').textContent, '已选 3')
  assert.ok(!byId('nextBatch').disabled && !byId('prefetchBox').hidden)
  const beforeClick = calls.length
  await byId('nextBatch').onclick()
  assert.deepEqual(rows(), titles(116))
  byId('showPicked').click()
  assert.deepEqual(rows(), ['歌曲105', '歌曲107', '歌曲106'])
  check(byId('pickList').querySelector('input'), false)
  assert.deepEqual(rows(), ['歌曲107', '歌曲106'])
  byId('showBatch').click()
  byId('firstBatch').click()
  assert.ok(!rows().includes('歌曲106'))
  byId('showPicked').click()
  assert.deepEqual(rows(), ['歌曲107', '歌曲106'])
  assert.equal(calls.length, beforeClick)
  assert.deepEqual(calls.filter(key => ['listening', 'likes', 'albums'].includes(key)).sort(),
    ['albums', 'likes', 'listening'])
})

test('连续调整原专辑、歌手和红心过滤，有无新歌都保留全部勾选', async t => {
  const songs = catalog.similar.songs.map(row => {
    if ([101, 111].includes(row.id)) return { ...row, albumId: 1 }
    if (row.id === 115) return { ...row, artists: [{ id: 1 }] }
    return row
  })
  const { byId, filter, check, until } = await setup(t, key => {
    if (key === 'similar') return Response.json({ songs })
    if (key === 'likes') return Response.json({ ...catalog.likes, songIds: songs.map(row => row.id) })
  })
  byId('recLimit').value = '10'
  byId('exploration').value = '70'
  check(byId('excludeAlbums'), false)
  byId('startDiscovery').click()
  const ready = () => byId('prefetchStatus')?.textContent.includes('已备好')
  await until(ready)
  const rows = () => [...byId('pickList').querySelectorAll('strong')].map(el => el.textContent)
  const first = rows()
  const boxes = [...byId('pickList').querySelectorAll('input')]
  for (const id of [101, 104, 107]) check(boxes[first.indexOf(song(id).name)])
  check(byId('excludeAlbums'))
  assert.ok(!ready())
  check(byId('onlyNewArtists'))
  check(filter('likes'))
  await until(() => byId('prefetchStatus').textContent.includes('暂未找到新歌'))
  await byId('nextBatch').onclick()
  assert.deepEqual(rows(), first)
  assert.ok([...byId('pickList').querySelectorAll('input')].every((el, i) => el === boxes[i]))
  assert.equal(byId('showPicked').textContent, '已选 3')
  assert.match(byId('recFoot').textContent, /第 1 批/)
  check(filter('likes'), false)
  await until(ready)
  assert.equal(byId('showPicked').textContent, '已选 3')
  await byId('nextBatch').onclick()
  assert.equal(rows().length, 10)
  assert.ok(rows().every(name => !first.includes(name) && !['歌曲111', '歌曲115'].includes(name)))
  byId('showPicked').click()
  assert.deepEqual(rows(), ['歌曲101', '歌曲104', '歌曲107'])
})

test('预查补全合作歌手后，命中过滤的歌从推荐消失但仍在已选中', async t => {
  let picked
  let supplemented = false
  const { byId, filter, check, until } = await setup(t, key => {
    if (key === 'listening') return Response.json({ ...catalog.listening, songIds: [], artistIds: [500] })
    if (key === 'similar') return Response.json({ songs: catalog.similar.songs.slice(0, 11) })
    if (key === 'popular' && picked) {
      supplemented = true
      return Response.json({ songs: [{ ...picked, artists: [...picked.artists, { id: 500 }] }] })
    }
  })
  byId('recLimit').value = '10'
  check(filter('artists'))
  byId('startDiscovery').click()
  await until(() => byId('pickList'))
  const titles = () => [...byId('pickList').querySelectorAll('strong')].map(el => el.textContent)
  picked = catalog.similar.songs.find(song => song.name === titles()[0])
  check(byId('pickList').querySelector('input'))
  await until(() => byId('prefetchStatus').textContent.includes('已备好'))
  assert.ok(supplemented && titles().includes(picked.name))
  await byId('nextBatch').onclick()
  assert.equal(titles().length, 1)
  byId('firstBatch').click()
  assert.ok(!titles().includes(picked.name))
  byId('showPicked').click()
  assert.deepEqual(titles(), [picked.name])
})

test('账号过滤读取失败时停在设置，保留勾选，重新开始后再读歌单', async t => {
  let fail = true
  const { byId, filter, check, calls, cache, until } = await setup(t, key => {
    if (key === 'likes' && fail) return Response.json({}, { status: 503 })
  })
  check(filter('likes'))
  byId('startDiscovery').click()
  await flush()
  assert.deepEqual(calls, ['likes'])
  assert.ok(!cache.discovery && !byId('nextBatch'))
  assert.match(byId('recCoverage').textContent, /红心歌曲.*重试/)
  assert.ok(!byId('startDiscovery').hidden && !byId('startDiscovery').disabled)
  assert.ok(filter('likes').checked)
  fail = false
  byId('startDiscovery').click()
  await until(() => byId('nextBatch'))
  assert.deepEqual(calls.slice(0, 3), ['likes', 'likes', 'tracks'])
  assert.ok(!cache.discovery.batch.some(row => row.id === 103))
})

for (const stage of ['likes', 'tracks']) {
  const leave = stage === 'tracks'
  test(leave ? '读取原曲时离开阻止迟到结果' : '取消账号查询后返回设置，不再读取原曲', async t => {
    const pending = Promise.withResolvers()
    let active
    const { byId, filter, check, calls, cache, controller, until } = await setup(t, (key, signal) => {
      if (key !== stage) return
      active = signal
      return pending.promise
    })
    check(filter('likes'))
    byId('startDiscovery').click()
    await until(() => active)
    assert.ok(byId('startDiscovery').disabled && filter('likes').disabled)
    if (leave) controller.abort()
    else byId('cancelPick').click()
    assert.ok(active.aborted)
    pending.resolve(Response.json(catalog[stage]))
    await flush()
    t.mock.timers.tick(1000)
    await flush()
    assert.deepEqual(calls, leave ? ['likes', 'tracks'] : ['likes'])
    assert.ok(!cache.discovery && !byId('nextBatch'))
    if (!leave) assert.ok(!byId('startDiscovery').disabled && filter('likes').checked)
  })
}
