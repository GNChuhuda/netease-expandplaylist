import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseHTML } from 'linkedom'

const { document, window } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
Object.assign(globalThis, { window, document, Event: window.Event })
const { openReport, analyzePlaylist } = await import('../web/report.mjs')
const $ = id => document.getElementById(id)
const song = (id, albumId = id, extra = {}) => ({
  id, name: '演示歌曲' + id, albumId, album: '演示专辑' + albumId,
  artists: [{ id, name: '演示歌手' + id }], ...extra,
})

async function setup(t, songs, inspect = assert.fail) {
  const calls = []
  const controller = new AbortController()
  t.after(() => controller.abort())
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const method = new URL(url).pathname.split('/').pop()
    const body = JSON.parse(options.body)
    calls.push([method, body])
    if (method === 'tracks' && body.id === 999) return Response.json({
      songs, total: songs.length + 1, nextOffset: songs.length + 1,
    })
    const result = await inspect(method, body, options.signal)
    return result instanceof Response ? result : Response.json(result)
  })
  const expired = t.mock.fn()
  await openReport({
    source: { id: 999, name: '<img src=private>私人歌单', count: songs.length + 1 },
    expired, change: () => controller.abort(), delay: 0, signal: controller.signal,
  })
  return { calls, expired, controller }
}

test('按年代、热度、署名和专辑分组，未知不参与低热度，标题文字不推断演唱语言', () => {
  const report = analyzePlaylist({ originals: [
    song(1, 12, { name: '花', popularity: 50, releaseYear: 1989,
      artists: [{ id: 1, name: '甲' }, { id: 1, name: '甲' }, { id: 2, name: '乙' }] }),
    song(2, '12', { name: '海の花', popularity: 51, releaseYear: 1990 }),
    song(3, null, { name: 'Moon', artists: [], popularity: 90, releaseYear: 1998 }),
    song(4, 16, { name: '밤', popularity: 0 }),
  ] })
  assert.deepEqual(report.decades.map(row => row.count), [1, 2, 1])
  assert.deepEqual(report.heat.map(row => row.count), [1, 1, 1, 1])
  assert.deepEqual(report.scripts.map(row => row.label), ['汉字', '混合文字', '拉丁字母', '谚文'])
  assert.deepEqual(report.artists.map(row => row.count), [2, 1, 1])
  assert.deepEqual(report.albums.map(row => row.count), [2, 1])
  assert.equal(report.missingAlbums, 1)
  assert.equal(report.missingArtists, 1)
})

test('打开只读取选中歌单，文字转义，标题与外部封面不作为外部资源加载', async t => {
  const { calls } = await setup(t, [song(1, null, {
    artists: [{ id: 2, name: '<script>bad()</script>' }], cover: 'https://private.example/',
  })])
  assert.deepEqual(calls, [['tracks', { id: 999, offset: 0, limit: 500 }]])
  assert.equal($('picker').querySelector('script, img'), null)
  assert.match($('picker').textContent, /1 首无法读取/)
  assert.match($('picker').textContent, /不读取歌词/)
  assert.equal($('reportAlbums'), null)
  assert.ok($('reportDownload') && $('reportStyles'))
})

test('逐张核对只计不同歌曲编号的交集，空响应、无交集、混入其他专辑或缺失不当作已集齐', async t => {
  const { calls } = await setup(t, [song(1, 12), song(2, 12), song(3, 13), song(4, 14),
    song(5, 15), song(6, 16), song(7, 17), song(8, 18), song(9, 18)],
  (method, { id }) => {
    assert.equal(method, 'album')
    if (id === 12) return { songs: [song(1, 12), song('1', 12), song(2, 12)] }
    if (id === 13) return { songs: [song(3, 13), song(88, 13)] }
    if (id === 14) return { songs: [] }
    if (id === 15) return { songs: [song(81, 15)] }
    if (id === 16) return { songs: [song(6, 17)] }
    if (id === 17) return Response.json({}, { status: 404 })
    if (id === 18) return { songs: [song(8, 18)] }
    assert.fail()
  })
  await $('reportAlbums').onclick()
  assert.equal(calls.length, 8)
  const text = $('reportAlbumsResult').textContent
  assert.match(text, /已集齐 1 张 · 未集齐 1 张 · 无法确认 5 张/)
  assert.match(text, /2 \/ 2 首/)
  assert.match(text, /1 \/ 2 首/)
  assert.match(text, /另有 1 首未匹配/)
})

test('曲风查询先去重并跳过原歌单，最多读取 12 张公开歌单的标签，不采集听歌历史', async t => {
  const { calls } = await setup(t, Array.from({ length: 90 }, (_, i) => song(i + 1)), (method, body) => {
    if (method === 'related') {
      const key = 1000 + body.id * 10
      return { playlists: [999, key, key, key + 1, key + 2].map(id => ({ id })) }
    }
    assert.equal(method, 'tracks')
    assert.deepEqual(body, { id: body.id, limit: 1, publicOnly: true, offset: 0 })
    return { songs: [], styleTags: ['摇滚', '摇滚', '民谣'] }
  })
  await $('reportStyles').onclick()
  assert.equal(calls.filter(([method]) => method === 'related').length, 6)
  const lists = calls.filter(([method, body]) => method === 'tracks' && body.publicOnly)
  assert.equal(new Set(lists.map(([, body]) => body.id)).size, 12)
  assert.equal(calls.length, 19)
  assert.match($('reportStylesResult').textContent, /摇滚\s+12 张 · 100%/)
})

test('取消或离开时中止在途查询，迟到的返回值不进入本页', async t => {
  const requests = []
  const { controller } = await setup(t, [song(1), song(2)], (method, _, signal) => {
    const deferred = Promise.withResolvers()
    requests.push({ signal, deferred })
    return deferred.promise
  })
  for (const leave of [false, true]) {
    const searching = $('reportAlbums').onclick()
    const { signal, deferred } = requests.at(-1)
    assert.ok($('reportStyles').disabled)
    if (leave) controller.abort()
    else await $('reportAlbums').onclick()
    assert.ok(signal.aborted)
    deferred.resolve({ songs: [song(1)] })
    await searching
    assert.equal($('reportAlbumsResult').textContent, '')
    if (!leave) assert.match($('reportAlbumsStatus').textContent, /已取消/)
  }
  assert.equal(requests.length, 2)
})

test('查询遇到限流或会话过期立即停止，无中间结果冒充已完成统计', async t => {
  let status = 429
  const { calls, expired } = await setup(t, [song(1), song(2)], () => Response.json({}, { status }))
  await $('reportAlbums').onclick()
  assert.match($('reportAlbumsStatus').textContent, /重试/)
  assert.equal(calls.length, 2)
  status = 401
  await $('reportStyles').onclick()
  assert.equal(calls.length, 3)
  assert.equal(expired.mock.calls.length, 1)
})

test('用户点击才在本地生成不含歌单、歌曲、艺人、专辑名称的汇总 PNG', async t => {
  const { calls } = await setup(t, [song(1)])
  const text = []
  const create = document.createElement.bind(document)
  const link = create('a')
  let saves = 0
  link.click = () => { saves++ }
  t.mock.method(document, 'createElement', name => {
    if (name === 'a') return link
    if (name === 'canvas') return {
      getContext: () => ({ fillText(value) { text.push(value) }, fillRect() {} }),
      toBlob(callback) { callback(new Blob()) },
    }
    return create(name)
  })
  t.mock.method(URL, 'createObjectURL', file => {
    assert.equal(file.type, 'image/png')
    return 'blob:mock'
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  assert.equal(saves, 0)
  await $('reportDownload').onclick()
  assert.equal(calls.length, 1)
  assert.equal(saves, 1)
  assert.match(link.download, /\.png$/)
  assert.match(text.join(' '), /歌单分析报告/)
  assert.doesNotMatch(text.join(' ') + link.download, /private|演示|私人歌单|999/)
})
