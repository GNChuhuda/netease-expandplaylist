import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, throwIfAborted } from '../web/expand.mjs'

function replace(t, obj, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key)
  Object.defineProperty(obj, key, { value, configurable: true })
  t.after(() => {
    if (descriptor) Object.defineProperty(obj, key, descriptor)
    else delete obj[key]
  })
}

async function browser(t) {
  const node = { addEventListener() {} }
  replace(t, globalThis, 'document', { ...node, getElementById: () => node })
  replace(t, globalThis, 'window', { ...node, top: node, self: node })
  const ui = await import('../web/ui.mjs')
  ui.setApiAccount(null)
  return ui
}

test('缺少 randomUUID 和 throwIfAborted 时仍可取码；退出后更换安全标签页标识', async (t) => {
  replace(t, crypto, 'randomUUID', undefined)
  const { api, setApiAccount, newTabId } = await browser(t)
  const signal = new AbortController().signal
  replace(t, signal, 'throwIfAborted', undefined)
  const tabs = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    tabs.push(options.headers['X-Studio-Tab'])
    return Response.json({ image: 'mock' }, { headers: { 'X-Studio-Session': 'sealed' } })
  })
  assert.deepEqual(await api('qr', {}, signal), { image: 'mock' })
  await api('check', {}, signal)
  setApiAccount(null)
  await api('qr', {}, signal)
  assert.match(tabs[0], /^[a-f\d]{8}-(?:[a-f\d]{4})-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/)
  assert.equal(tabs[0], tabs[1])
  assert.notEqual(tabs[0], tabs[2])
  replace(t, crypto, 'getRandomValues', undefined)
  assert.throws(newTabId, /安全随机数/)
})

test('缺少 AbortSignal.timeout 时请求结束即清理计时器，区分限流和网络错误', async (t) => {
  replace(t, AbortSignal, 'timeout', undefined)
  const { api } = await browser(t)
  const cleared = t.mock.method(globalThis, 'clearTimeout')
  const timers = t.mock.method(globalThis, 'setTimeout')
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/logout')) return Response.json({})
    if (url.endsWith('/qr')) return Response.json({}, { status: 429 })
    throw new TypeError('offline')
  })
  await api('logout')
  await assert.rejects(api('qr'), (error) => error.status === 429 && !error.kind)
  await assert.rejects(api('session'), { kind: 'network' })
  const calls = timers.mock.calls.filter(({ arguments: [, ms] }) => ms === 8000 || ms === 35000)
  assert.deepEqual(calls.map((call) => call.arguments[1]), [8000, 35000, 35000])
  for (const call of calls)
    assert.ok(cleared.mock.calls.some((item) => item.arguments[0] === call.result))
})

test('旧式取消信号仍能在分析前和分析中终止请求', async () => {
  const signal = { aborted: false }
  assert.throws(() => throwIfAborted({ aborted: true }), { name: 'AbortError' })
  const source = { id: 1, count: 1 }
  await assert.rejects(analyze({
    signal, source,
    async api() { signal.aborted = true },
  }), { name: 'AbortError' })
})

// Resolve replies in either order to exercise the real tab/envelope handling
// without a network request, login, or playlist write.
async function signedInTab(t) {
  const ui = await browser(t)
  const activity = []
  const calls = []
  document.dispatchEvent = event => activity.push(event.type)
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const response = Promise.withResolvers()
    calls.push({
      method: new URL(url).pathname.slice(5), options,
      reply(value, token, status = 200) {
        response.resolve(Response.json(value, { status, headers: { 'X-Studio-Session': token } }))
      },
    })
    return response.promise
  })
  ui.setApiAccount({ id: 11 })
  const start = ui.api('playlists')
  calls[0].reply({ playlists: [] }, 'initial')
  await start
  assert.deepEqual(activity, ['session-request'])
  return { ...ui, calls, activity }
}

for (const startFirst of [true, false]) {
  for (const replyFirst of [true, false]) {
    test('后台预查' + (startFirst ? '先发' : '后发') + (replyFirst ? '先回' : '后回') +
      '，不覆盖创建、写入或过滤会话，不延长闲置时间', async t => {
      const { api, prefetchSimilar, calls, activity } = await signedInTab(t)
      let current = 'initial'
      for (const [method, body, result] of [
        ['create', { name: '示例', privacy: 10 }, { id: 99 }],
        ['add', { id: 99, ids: [12] }, {}],
        ['exclusions', { scope: 'listening' }, { songIds: [12] }],
      ]) {
        const before = calls.length
        const events = activity.length
        const background = () => prefetchSimilar('similar', { id: 37 }, new AbortController().signal)
        let pre
        if (startFirst) pre = background()
        const user = api(method, body)
        if (!startFirst) pre = background()
        const requests = calls.slice(before)
        assert.equal(requests.length, 2)
        const scan = requests.find(r => r.method === 'similar')
        const action = requests.find(r => r.method === method)
        assert.deepEqual(JSON.parse(scan.options.body), { id: 37 })
        assert.equal(scan.options.credentials, 'omit')
        assert.equal(scan.options.cache, 'no-store')
        for (const r of [scan, action]) {
          assert.equal(r.options.headers['X-Studio-Session'], current)
          assert.equal(r.options.headers['X-Studio-User'], '11')
          assert.equal(r.options.headers['X-Studio-Tab'], calls[0].options.headers['X-Studio-Tab'])
        }
        const songs = { songs: [{ id: 38 }] }
        const finishScan = async () => {
          scan.reply(songs, 'stale-background')
          assert.deepEqual(await pre, songs)
        }
        if (replyFirst) {
          await finishScan()
          assert.equal(activity.length, events)
        }
        current = 'after-' + method
        action.reply(result, current)
        assert.deepEqual(await user, result)
        if (!replyFirst) await finishScan()
        assert.equal(activity.length, events + 1)
      }
      const check = api('playlists')
      assert.equal(calls.at(-1).options.headers['X-Studio-Session'], current)
      calls.at(-1).reply({ playlists: [] }, 'done')
      await check
    })
  }
}

test('提前补充候选只查公开来源，不读取个人歌单、不更新会话或闲置时间', async t => {
  const { api, prefetchCatalog, calls, activity } = await signedInTab(t)
  for (const [method, data] of [
    ['tracks', { id: 1 }], ['tracks', { publicOnly: 'true' }], ['tracks', { publicOnly: false }],
    ['exclusions', {}], ['playlists', {}], ['add', {}], ['create', {}], ['logout', {}],
  ]) await assert.rejects(prefetchCatalog(method, data))
  assert.equal(calls.length, 1)
  for (const method of ['related', 'popular', 'tracks']) {
    const read = prefetchCatalog(method, method === 'tracks' ? { id: 1, publicOnly: true } : { id: 1 })
    assert.equal(calls.at(-1).method, method)
    calls.at(-1).reply({}, 'foreign')
    await read
  }
  assert.deepEqual(activity, ['session-request'])
  const check = api('playlists')
  assert.equal(calls.at(-1).options.headers['X-Studio-Session'], 'initial')
  calls.at(-1).reply({ playlists: [] }, 'ok')
  await check
})

test('后台相似歌入口只允许查询相似歌曲，错误回包无权清空前台会话', async t => {
  const { api, prefetchSimilar, calls, activity } = await signedInTab(t)
  for (const method of ['exclusions', 'tracks', 'popular', 'create', 'add', 'logout', 'session', 'qr']) {
    const blocked = prefetchSimilar(method, {}, new AbortController().signal)
    assert.equal(calls.length, 1)
    await assert.rejects(blocked)
  }
  for (const status of [401, 409, 429]) {
    const query = prefetchSimilar('similar', { id: 37 }, new AbortController().signal)
    calls.at(-1).reply({ message: '不可用' }, 'clear', status)
    await assert.rejects(query, { status })
  }
  assert.deepEqual(activity, ['session-request'])
  const check = api('playlists')
  assert.equal(calls.at(-1).options.headers['X-Studio-Session'], 'initial')
  calls.at(-1).reply({ playlists: [] }, 'ok')
  await check
})

test('退出重登后，旧后台查询迟到返回也不会进入新账号', async t => {
  const { api, prefetchSimilar, calls, activity, setApiAccount } = await signedInTab(t)
  const old = prefetchSimilar('similar', { id: 37 }, new AbortController().signal)
  const scan = calls.at(-1)
  setApiAccount(null)
  setApiAccount({ id: 22 })
  const login = api('playlists')
  calls.at(-1).reply({ playlists: [] }, 'new-account')
  await login
  scan.reply({ songs: [{ id: 38 }] }, 'old-account')
  await assert.rejects(old, { name: 'AbortError' })
  assert.equal(activity.length, 2)
  const check = api('playlists')
  assert.equal(calls.at(-1).options.headers['X-Studio-Session'], 'new-account')
  assert.equal(calls.at(-1).options.headers['X-Studio-User'], '22')
  assert.notEqual(calls.at(-1).options.headers['X-Studio-Tab'], scan.options.headers['X-Studio-Tab'])
  calls.at(-1).reply({ playlists: [] }, 'ok')
  await check
})
