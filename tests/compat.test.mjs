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
