import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { setImmediate as flush } from 'node:timers/promises'
import { parseHTML } from 'linkedom'
import { encodeResume, readResume } from '../web/resume.mjs'

// Exercise the actual preview, verification and write dialogs. No live login,
// downloads, playlist changes or network access.
const { document, window } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
const $ = id => document.getElementById(id)
const modal = $('modal')
modal.showModal = () => { modal.open = true }
modal.close = () => { modal.open = false }
const scope = { addEventListener() {} }
scope.top = scope.self = scope
Object.assign(globalThis, { document, window: scope, Event: window.Event })
const { setApiAccount, discardDialog } = await import('../web/ui.mjs')
const { preview } = await import('../web/preview.mjs')
const { importResume, verifyTarget, chooseTarget } = await import('../web/transfer-view.mjs')

const user = { id: 42, name: '演示用户' }
const source = { id: 7, name: '私人来源', owned: true, appendable: true, count: 3 }
const target = { id: 8, name: '旧歌单', owned: true, appendable: true, count: 5 }
const sequence = n => Array.from({ length: n }, (_, i) => i + 1)
const title = () => $('modalTitle').textContent
const primary = () => $('actions').querySelector('.primary')
const destination = (ids = []) => ({ id: 8, name: '最新名称', private: false, ids })
const failure = status => Response.json({ message: '模拟响应中断' }, { status })

function setup(t, respond, n = 4) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  setApiAccount(user)
  t.after(() => { discardDialog(); setApiAccount(null) })
  const calls = []
  const files = []
  const songs = sequence(n).map(id => ({ id, name: '示例歌曲' + id, artist: '示例艺人', album: '专辑' }))
  const options = {
    user, source, name: '我的新歌单', privacy: 10, save: t.mock.fn(), expired: t.mock.fn(),
    playlists: [source, target,
      { id: 9, name: '收藏', owned: false, appendable: true },
      { id: 10, name: '红心', owned: true, appendable: false }],
    cache: { result: { songs, originalCount: 1, addedCount: n - 1, albums: [] } },
  }
  t.mock.method(URL, 'createObjectURL', file => { files.push(file); return 'blob:mock' })
  t.mock.method(URL, 'revokeObjectURL', () => {})
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const method = new URL(url).pathname.split('/').pop()
    const body = JSON.parse(request.body)
    calls.push({ method, body, session: request.headers['X-Studio-Session'], account: request.headers['X-Studio-User'] })
    const response = await respond(method, body, request.signal)
    if (response instanceof Response) return response
    return Response.json(response, { headers: { 'X-Studio-Session': 'sealed-' + method } })
  })
  async function until(condition) {
    for (let i = 0; i < 60 && !condition(); i++) {
      await flush()
      t.mock.timers.tick(250)
    }
    assert.ok(condition(), title() + ' ' + $('content').textContent.slice(0, 100))
  }
  const screen = name => until(() => title() === name)
  return { calls, files, options, until, screen }
}

function pick(id) {
  const select = $('appendTarget')
  assert.ok([...select.children].some(row => Number(row.value) === id))
  // linkedom exposes only a getter for the select value.
  Object.defineProperty(select, 'value', { value: String(id), configurable: true })
  select.onchange()
  assert.equal(primary().disabled, false)
  primary().click()
}

test('预览后只列出自己的可编辑歌单，核对服务端名称和缺失曲目，再显式确认追加', async t => {
  const { options, calls, files, screen } = setup(t, method => {
    if (method === 'inspect') return destination([2, 4, 8])
    if (method === 'append') return { id: 8, added: 1, skipped: 1 }
    assert.fail()
  })
  await preview(options)
  $('appendChoice').click()
  assert.equal(title(), '追加到已有歌单')
  assert.deepEqual([...$('appendTarget').children].map(row => row.value), ['7', '8'])
  assert.ok(primary().disabled)
  $('targetQuery').value = '旧歌'
  $('targetQuery').oninput()
  assert.equal($('appendTarget').children.length, 1)
  assert.equal(calls.length, 0)
  pick(8)
  await screen('确认追加到已有歌单')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, { id: 8 })
  assert.match($('content').textContent, /最新名称/)
  assert.match($('content').textContent, /公开/)
  assert.deepEqual([...$('pendingIds').children].map(li => li.textContent.split(' · ')[0]), ['示例歌曲1', '示例歌曲3'])
  assert.equal(files.length, 0)
  primary().click()
  await screen('追加完成')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], {
    method: 'append', body: { id: 8, ids: [1, 3], confirm: true }, account: '42', session: 'sealed-inspect',
  })
  assert.equal(files.length, 0)
  assert.equal(options.save.mock.calls[0].arguments[0].added, 1)
  assert.match($('content').textContent, /跳过 3 首/)
})

test('无可编辑目标或选择的歌曲已经全部存在时不写入，同一来源歌单给出明确提示', async t => {
  const { options, calls } = setup(t, () => ({ id: 7, name: '<script>测试</script>', private: null, ids: [2, 1] }))
  chooseTarget({ ...options, playlists: [] }, options.cache.result, assert.fail)
  assert.equal(title(), '暂无可追加的歌单')
  assert.equal(calls.length, 0)
  await verifyTarget(options, { id: 7, songIds: [1, 2] })
  assert.equal(title(), '全部曲目已在目标中')
  assert.deepEqual(calls.map(c => c.method), ['inspect'])
  assert.equal($('content').querySelector('script'), null)
  await verifyTarget(options, { id: 7, songIds: [2, 3] })
  assert.match($('content').textContent, /来源歌单/)
  assert.match($('content').textContent, /可见范围未知/)
  $('actions').firstElementChild.click()
  assert.equal(modal.open, false)
  assert.deepEqual(calls.map(c => c.method), ['inspect', 'inspect'])
})

test('续写文件先在本机验证账号，用户要求核对后才查询，仍需单独确认写入', async t => {
  const { options, calls, screen } = setup(t, method => method === 'inspect'
    ? destination([1, 7]) : { id: 8, added: 2, skipped: 0 })
  const file = new Blob([await encodeResume({ user, id: 8, songIds: [1, 2, 3] })])
  await importResume({ ...options, user: { id: 99 } }, file)
  assert.equal(title(), '无法导入续写文件')
  await importResume(options, file)
  assert.equal(title(), '核对续写文件')
  assert.equal(calls.length, 0)
  primary().click()
  await screen('确认追加到已有歌单')
  assert.deepEqual(calls.map(c => c.method), ['inspect'])
  assert.deepEqual([...$('pendingIds').children].map(li => li.textContent), ['2', '3'])
  primary().click()
  await screen('追加完成')
  assert.deepEqual(calls[1].body, { id: 8, ids: [2, 3], confirm: true })
})

test('追加中断后不自动重发，重新核对实际写入结果，只补仍缺少的歌曲', async t => {
  const actual = [1, 2]
  let writes = 0
  const { options, calls, files, screen } = setup(t, (method, body) => {
    if (method === 'inspect') return destination(actual)
    if (method !== 'append') assert.fail()
    if (++writes === 2) {
      actual.push(body.ids[0]) // first song succeeded before the connection failed
      return failure(502)
    }
    actual.push(...body.ids)
    return { id: 8, added: body.ids.length, skipped: 0 }
  }, 105)
  chooseTarget(options, options.cache.result, assert.fail)
  pick(8)
  await screen('确认追加到已有歌单')
  assert.equal($('pendingIds').children.length, 80)
  $('moreIds').click()
  assert.equal($('pendingIds').children.length, 103)
  $('checkpoint').checked = true
  primary().click()
  await screen('追加未完成')
  t.mock.timers.tick(5000)
  await flush()
  assert.equal(writes, 2)
  assert.equal(files.length, 1)
  assert.deepEqual(await readResume({ user, file: files[0] }), { id: 8, songIds: sequence(105).slice(2) })
  const first = options.save.mock.calls[0].arguments[0]
  assert.equal(first.written, 100)
  assert.match($('content').textContent, /100 \/ 103/)
  primary().click()
  await screen('确认追加到已有歌单')
  assert.equal(writes, 2)
  assert.equal($('pendingIds').children.length, 2)
  primary().click()
  await screen('追加完成')
  assert.deepEqual(calls.map(c => c.method), ['inspect', 'append', 'append', 'inspect', 'append'])
  assert.deepEqual(calls.at(-1).body, { id: 8, ids: [104, 105], confirm: true })
  assert.equal(options.save.mock.calls.at(-1).arguments[1], first)
})

test('核对缺少会话凭证或账号失效时不进入写入确认，写入失效时按中断处理', async t => {
  let status
  const { options, calls, until } = setup(t, method => {
    if (!status) return Response.json(destination())
    if (status === 401 || method === 'append') return failure(status)
    return destination()
  })
  const request = { id: 8, songIds: [1] }
  await verifyTarget(options, request)
  assert.equal(title(), '未能核对歌单')
  status = 401
  await verifyTarget(options, request)
  assert.equal(options.expired.mock.calls[0].arguments[0].status, 401)
  status = 409
  await verifyTarget(options, request)
  assert.equal(title(), '确认追加到已有歌单')
  primary().click()
  await until(() => options.expired.mock.calls.length === 2)
  const [error, writing] = options.expired.mock.calls[1].arguments
  assert.equal(error.status, 409)
  assert.equal(writing, true)
  assert.equal(options.save.mock.calls.length, 0)
  assert.deepEqual(calls.map(c => c.method), ['inspect', 'inspect', 'inspect', 'append'])
})

test('新建时获知目标后才下载计划，部分写入后核对该目标，不会重复创建', async t => {
  const actual = []
  const savedBeforeAdd = []
  const { options, calls, files, screen } = setup(t, (method, body) => {
    if (method === 'create') return { id: 91 }
    if (method === 'add') {
      savedBeforeAdd.push(files.length)
      if (actual.length) {
        actual.push(body.ids[0])
        return failure(502)
      }
      actual.push(...body.ids)
      return {}
    }
    if (method === 'inspect') return { id: 91, name: options.name, private: true, ids: actual }
    if (method === 'append') return { id: 91, added: body.ids.length, skipped: 0 }
    assert.fail()
  }, 104)
  await preview(options)
  $('checkpoint').checked = true
  assert.equal(calls.length, 0)
  assert.equal(files.length, 0)
  primary().click()
  await screen('歌单已创建，写入未完成')
  assert.deepEqual(calls.map(c => c.method), ['create', 'add', 'add'])
  assert.deepEqual(savedBeforeAdd, [1, 1])
  assert.deepEqual(await readResume({ user, file: files[0] }), { id: 91, songIds: sequence(104) })
  const first = options.save.mock.calls[0].arguments[0]
  assert.equal(first.newPlaylistId, 91)
  assert.equal(first.written, 100)
  primary().click()
  await screen('确认追加到已有歌单')
  assert.deepEqual(calls.at(-1).body, { id: 91 })
  assert.match($('content').textContent, /仅自己可见/)
  primary().click()
  await screen('追加完成')
  assert.deepEqual(calls.map(c => c.method), ['create', 'add', 'add', 'inspect', 'append'])
  assert.deepEqual(calls.at(-1).body, { id: 91, ids: [102, 103, 104], confirm: true })
  assert.equal(options.save.mock.calls.at(-1).arguments[1], first)
})

test('未获知新歌单编号时不生成续写文件，也不出现盲目重试入口', async t => {
  const { options, calls, files, screen } = setup(t, () => failure(502))
  await preview(options)
  $('checkpoint').checked = true
  primary().click()
  await screen('未能确认创建结果')
  assert.deepEqual(calls.map(c => c.method), ['create'])
  assert.equal(files.length, 0)
  assert.equal(options.save.mock.calls.length, 0)
  assert.doesNotMatch($('actions').textContent, /续写|重试/)
})

test('核对期间点取消会中止请求，延迟响应不会重新打开确认框', async t => {
  const pending = Promise.withResolvers()
  let signal
  const { options, calls } = setup(t, (_, __, requestSignal) => {
    signal = requestSignal
    return pending.promise
  })
  const checking = verifyTarget(options, { id: 8, songIds: [1] })
  $('actions').firstElementChild.click()
  assert.ok(signal.aborted)
  pending.resolve(destination())
  await checking
  assert.equal(modal.open, false)
  assert.deepEqual(calls.map(c => c.method), ['inspect'])
})
