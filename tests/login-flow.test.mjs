import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'

const qr = () => Response.json({ image: 'data:image/png;base64,AA==' },
  { headers: { 'X-Studio-Session': 'mock-envelope' } })
const online = () => Response.json({ user: null })
const offline = () => { throw new TypeError('offline') }

// Each import runs the real login page. Only browser primitives and network
// responses are simulated. No request leaves the test process.
async function openPage(t, ...replies) {
  const nodes = new Map()
  function get(id) {
    if (!nodes.has(id)) nodes.set(id, Object.assign(new EventTarget(), {
      id, setAttribute() {}, removeAttribute() {},
      replaceChildren(...children) { this.children = children },
    }))
    return nodes.get(id)
  }
  const window = new EventTarget()
  window.top = window.self = window
  window.scrollTo = () => {}
  Object.assign(globalThis, {
    window, document: Object.assign(new EventTarget(), {
      hidden: false, getElementById: get, querySelectorAll: () => [],
    }),
    Image: class {},
    IntersectionObserver: class { observe() {} },
  })
  t.after(() => {
    for (const key of ['window', 'document', 'Image', 'IntersectionObserver']) delete globalThis[key]
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ endpoint: new URL(url).pathname.slice(5), ...options })
    return replies.shift()(options)
  })
  await import('../web/studio.mjs?test=' + encodeURIComponent(t.name))
  await flush()
  return {
    get, calls, methods: () => calls.map((call) => call.endpoint),
    async tick(ms) { t.mock.timers.tick(ms); await flush() },
  }
}

test('取码限流时不自动重试', async (t) => {
  const { get, methods, tick } = await openPage(t, () => Response.json({}, { status: 429 }))
  await tick(30000)
  assert.deepEqual(methods(), ['qr'])
  assert.equal(get('login').disabled, false)
})

test('扫码轮询断网不会自动替换二维码', async (t) => {
  const { get, calls, methods, tick } = await openPage(t, qr, offline, online)
  assert.equal(get('qrImage').children[0].src, 'data:image/png;base64,AA==')
  await tick(2500)
  await tick(30000)
  assert.deepEqual(methods(), ['qr', 'check', 'session'])
  const [, check, probe] = calls
  assert.equal(check.headers['X-Studio-Session'], 'mock-envelope')
  assert.equal(probe.method, 'POST')
  assert.equal(probe.credentials, 'omit')
  assert.equal(probe.body, '{}')
  assert.deepEqual(Object.keys(probe.headers).sort(), ['Content-Type', 'X-Studio-Tab'])
  assert.notEqual(probe.headers['X-Studio-Tab'], check.headers['X-Studio-Tab'])
  assert.equal(get('login').disabled, false)
})

test('取码满 20 秒后取消请求，连接恢复后自动获取二维码', async (t) => {
  const stall = ({ signal }) => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  const { get, calls, methods, tick } = await openPage(t, stall, online, qr)
  await tick(19999)
  assert.deepEqual(methods(), ['qr'])
  await tick(1)
  assert.ok(calls[0].signal.aborted)
  assert.deepEqual(methods(), ['qr', 'session', 'qr'])
  assert.equal(get('qrState').textContent, '请扫码登录')
  assert.equal(get('connectionResult').hidden, true)
})

test('取码连续断网时最多自动重试一次', async (t) => {
  const { get, methods, tick } = await openPage(t, offline, online, offline, online)
  await tick(30000)
  assert.deepEqual(methods(), ['qr', 'session', 'qr', 'session'])
  assert.equal(get('login').disabled, false)
})

test('检测失败提示手机热点，用户可单独重新检测连接', async (t) => {
  const { get, methods } = await openPage(t, offline, offline, online)
  assert.match(get('connectionResult').textContent, /手机热点/)
  assert.equal(get('connectionTest').disabled, false)
  assert.equal(get('connectionTest').hidden, false)
  await get('connectionTest').onclick()
  assert.deepEqual(methods(), ['qr', 'session', 'session'])
  assert.match(get('connectionResult').textContent, /已连通/)
})

test('手动刷新取消检测，迟到的检测结果不会替换当前二维码', async (t) => {
  const pending = Promise.withResolvers()
  const { get, calls, methods } = await openPage(t, offline, () => pending.promise, qr)
  assert.equal(get('login').disabled, false)
  get('login').onclick()
  assert.ok(calls[1].signal.aborted)
  pending.resolve(online())
  await flush()
  assert.deepEqual(methods(), ['qr', 'session', 'qr'])
  assert.equal(get('qrState').textContent, '请扫码登录')
  assert.equal(get('connectionResult').hidden, true)
})

test('检测完成时页面已隐藏，不在后台重新取码', async (t) => {
  const pending = Promise.withResolvers()
  const { methods } = await openPage(t, offline, () => pending.promise)
  document.hidden = true
  pending.resolve(online())
  await flush()
  assert.deepEqual(methods(), ['qr', 'session'])
})
