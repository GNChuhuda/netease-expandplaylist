import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'
import { serializeDraft, readDraft } from '../web/drafts.mjs'
import { createDiscovery } from '../web/discovery.mjs'
import { createSelection } from '../web/selection.mjs'

const user = { id: 456 }
const playlists = [{ id: 11, name: '示例甲', count: 1 }, { id: 12, name: '示例乙', count: 1 }]
const song = id => ({ id, name: '曲目' + id, albumId: id, artists: [{ id, name: '歌手' + id }] })
const candidates = Array.from({ length: 32 }, (_, i) => song(101 + i))
const data = { originals: [song(1)], evidence: [{ kind: 'similar', seedId: 1, sourceId: 1, songs: candidates }] }

async function setup(t, source, draft) {
  const { window, document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', { writable: true })
  const scope = { addEventListener() {} }
  scope.self = scope.top = scope
  Object.assign(globalThis, { window: scope, document, Event: window.Event })
  const $ = id => document.getElementById(id)
  const controller = new AbortController()
  t.after(() => controller.abort())
  const cache = { draft, albumTypes: draft.albumTypes, albumCache: new Map() }
  const options = { cache, source, signal: controller.signal, change: assert.fail, changed() {}, expired: assert.fail }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const method = new URL(url).pathname.slice(5)
    const { id } = JSON.parse(request.body)
    calls.push([method, id])
    if (method === 'tracks') return Response.json({ songs: [song(id - 10)], total: 1 })
    if (method === 'album') return Response.json({ songs: [song(1), song(2)], album: { name: '示例专辑' } })
    if (method === 'related') return Response.json({ playlists: [] })
    if (method === 'similar') return Response.json({ songs: candidates })
    if (method === 'popular') return Response.json({ songs: [] })
    throw new Error('不应请求 ' + method)
  })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1750000000000 })
  async function until(done) {
    for (let i = 0; i < 50 && !done(); i++) {
      t.mock.timers.tick(250)
      await flush()
    }
    assert.ok(done())
  }
  return { $, cache, options, calls, until }
}

test('自选导入后重查来源、打开专辑视图，提示过期勾选。取消后再次打开不会重复套用草稿', async t => {
  const source = playlists[0]
  const selection = createSelection({ songs: [song(1), song(3)], albums: [], originalCount: 1 })
  selection.setMany(selection.list(), true)
  const text = await serializeDraft({ user, mode: 'custom', source,
    cache: { selection, pickerView: { view: 'albums' } } })
  const draft = await readDraft({ user, playlists, file: new Blob([text]) })
  const { $, options, calls, cache, until } = await setup(t, source, draft)
  const { openPicker } = await import('../web/picker.mjs')
  const ready = openPicker(options)
  await until(() => cache.selection)
  await ready
  assert.deepEqual(calls, [['tracks', 11], ['album', 1]])
  assert.equal(cache.draft, undefined)
  assert.equal(cache.selection.size, 1)
  assert.equal(cache.selection.has(song(1)), true)
  assert.equal(cache.pickerView.view, 'albums')
  assert.match($('pickBody').textContent, /恢复 1 首勾选。另有 1 首/)
  $('pickClear').click()
  await openPicker(options)
  assert.equal(cache.selection.size, 0)
  assert.equal(calls.length, 2)
})

for (const operation of [null, 'mix', 'weighted']) {
  test((operation || '单歌单') + ' 推荐草稿在主动开始后恢复勾选，账号过滤关闭，下一批不重复', async t => {
    const source = operation ? { ...playlists[0], fusion: { sources: playlists, operation,
      recommended: true, weights: operation === 'mix' ? [1, 1] : [75, 25] } } : playlists[0]
    const state = createDiscovery(data, { preferences: { limit: 10 },
      exclusions: { songIds: new Set([102]) } })
    state.markDisplayed()
    state.toggle(state.batch[1], true)
    state.next()
    state.markDisplayed()
    state.toggle(state.batch[2], true)
    state.queueSettings({ profile: 'nostalgia' })
    state.includeOriginals = true
    const text = await serializeDraft({ user, source, mode: operation ? 'fusion' : 'discover',
      cache: { discovery: state } })
    const draft = await readDraft({ user, playlists, file: new Blob([text]) })
    const { $, cache, options, calls, until } = await setup(t, source, draft)
    const { openDiscovery } = await import('../web/discover-view.mjs')
    await openDiscovery(options)
    assert.equal($('recProfile').dataset.value, 'nostalgia')
    assert.equal($('recLimit').value, '10')
    assert.match($('recPolicy').textContent, /草稿含 2 首勾选/)
    assert.ok([...document.querySelectorAll('[data-exclude]')].every(el => !el.checked))
    assert.deepEqual(calls, [])
    $('startDiscovery').click()
    await until(() => cache.discovery?.preparedCount === 10)
    assert.deepEqual(calls.filter(([method]) => method === 'tracks').map(([, id]) => id), operation ? [11, 12] : [11])
    assert.ok(calls.every(([method]) => ['tracks', 'similar', 'popular', 'related'].includes(method)))
    assert.equal(cache.draft, undefined)
    assert.equal($('showPicked').getAttribute('aria-pressed'), 'true')
    assert.equal($('pickList').children.length, 2)
    assert.equal(cache.discovery.size, 2)
    assert.equal(cache.discovery.includeOriginals, true)
    $('showBatch').click()
    assert.equal($('batchPosition').textContent, '2 / 2')
    $('prevBatch').click()
    assert.equal($('batchPosition').textContent, '1 / 2')
    $('latestBatch').click()
    await $('nextBatch').onclick()
    assert.equal(cache.discovery.number, 3)
    assert.equal(cache.discovery.profile, 'nostalgia')
    assert.equal(cache.discovery.size, 2)
    const old = new Set(draft.batches.flatMap(b => b.songs.map(s => s.id)))
    assert.ok(cache.discovery.batch.every(s => !old.has(s.id)))
  })
}
