import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseHTML } from 'linkedom'
import { API_ORIGIN, BACKUP_ORIGIN } from '../web/endpoint.mjs'

const backup = 'https://shiyin-connect.pages.dev'
const reply = (data, session) => Response.json(data, {
  headers: session ? { 'X-Studio-Session': session } : {},
})
const online = () => reply({ user: null }, 'ignored-probe-header')
const offline = () => { throw new TypeError('offline') }
const stall = ({ signal }) => new Promise((_, reject) =>
  signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
const qr = () => reply({ image: 'data:image/png;base64,AA==' }, 'qr-envelope')

// Mirror the Pages module layout, including the two shared docs modules.
// A separate directory per test also isolates the real UI's in-memory session.
async function release(t) {
  const dir = await mkdtemp(join(tmpdir(), 'shiyin-route-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const web = new URL('../web/', import.meta.url)
  const docs = new URL('../docs/', import.meta.url)
  const shared = ['expand.mjs', 'album-types.mjs']
  const names = (await readdir(web)).filter(name =>
    name.endsWith('.mjs') && name !== 'endpoint.mjs' && !shared.includes(name))
  await Promise.all([
    ...names.map(name => copyFile(new URL(name, web), join(dir, name))),
    ...shared.map(name => copyFile(new URL(name, docs), join(dir, name))),
  ])
  assert.equal(BACKUP_ORIGIN, '')
  await writeFile(join(dir, 'endpoint.mjs'),
    'export const API_ORIGIN = ' + JSON.stringify(API_ORIGIN) +
    '\nexport const BACKUP_ORIGIN = ' + JSON.stringify(backup) + '\n')
  return name => import(pathToFileURL(join(dir, name)).href)
}

async function open(t, ...replies) {
  const load = await release(t)
  const { document, window } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
  const $ = id => document.getElementById(id)
  $('settingsForm').reset = $('name').setCustomValidity = $('modal').close = () => {}
  const scope = { scrollTo() {}, addEventListener: document.addEventListener.bind(document) }
  scope.top = scope.self = scope
  const nativeEvent = globalThis.Event
  Object.assign(globalThis, {
    document, window: scope, Event: window.Event, location: { hash: '' },
    Image: class { constructor() { return document.createElement('img') } },
  })
  t.after(() => {
    globalThis.Event = nativeEvent
    for (const name of ['window', 'document', 'location', 'Image']) delete globalThis[name]
  })
  const calls = []
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { origin, pathname } = new URL(url)
    const line = origin === API_ORIGIN ? '主' : origin === backup ? '备' : '未知'
    calls.push({ name: line + pathname.slice(5), ...options })
    return replies.shift()(options)
  })
  const ui = await load('ui.mjs')
  assert.equal(ui.hasBackup, true)
  await load('studio.mjs')
  await flush()
  t.after(() => {
    const probes = calls.filter(call => call.name.endsWith('session'))
    const tabs = new Set()
    for (const call of probes) {
      assert.equal(call.method, 'POST')
      assert.equal(call.credentials, 'omit')
      assert.equal(call.referrerPolicy, 'no-referrer')
      assert.equal(call.redirect, 'error')
      assert.equal(call.cache, 'no-store')
      assert.equal(call.body, '{}')
      assert.deepEqual(Object.keys(call.headers).sort(), ['Content-Type', 'X-Studio-Tab'])
      tabs.add(call.headers['X-Studio-Tab'])
    }
    assert.equal(tabs.size, probes.length)
    for (const call of calls.filter(call => !call.name.endsWith('session')))
      assert.ok(!tabs.has(call.headers['X-Studio-Tab']))
  })
  return {
    ui, $, calls, names: () => calls.map(call => call.name),
    async tick(ms) { t.mock.timers.tick(ms); await flush() },
  }
}

test('主线挂起时只向备用线路取一次码，扫码、登录、核对和写入均固定线路', async t => {
  const { $, calls, names, tick, ui } = await open(t, stall, online, qr,
    () => reply({ code: 802 }),
    () => reply({ code: 803, user: { id: 20, name: '演示' } }, 'signed-in'),
    () => reply({ playlists: [] }),
    online, offline,
    () => reply({ id: 42, ids: [], private: true }, 'checked'), offline)
  assert.deepEqual(names(), ['主session', '备session', '备qr'])
  assert.ok(calls[0].signal.aborted)
  assert.equal(calls[2].headers['X-Studio-Session'], undefined)
  assert.match($('qrState').textContent, /备用线路/)
  await tick(2500)
  assert.match($('qrState').textContent, /确认/)
  await tick(2500)
  assert.equal($('profile').hidden, false)
  assert.equal(await ui.probeConnection(), 'ok')
  assert.equal(ui.currentLine(), backup)
  await ui.api('inspect', { id: 42 })
  await assert.rejects(ui.api('append', { id: 42, ids: [7], confirm: true }), { kind: 'network' })
  await tick(35000)
  assert.deepEqual(names(), ['主session', '备session', '备qr', '备check', '备check', '备playlists',
    '主session', '备session', '备inspect', '备append'])
  for (const i of [3, 4, 5, 8, 9]) {
    const headers = calls[i].headers
    assert.equal(headers['X-Studio-Tab'], calls[2].headers['X-Studio-Tab'])
    assert.equal(headers['X-Studio-User'], i < 5 ? undefined : '20')
    assert.equal(headers['X-Studio-Session'], i < 5 ? 'qr-envelope' : i === 9 ? 'checked' : 'signed-in')
  }
})

test('主线路已显示二维码，轮询断网只作匿名诊断，不把二维码或会话移到备用线路', async t => {
  const late = Promise.withResolvers()
  const { $, calls, names, tick } = await open(t, online, () => late.promise, qr, offline, offline, online)
  assert.ok($('qrImage').querySelector('img'))
  late.resolve(online())
  await flush()
  await tick(2500)
  await tick(30000)
  assert.deepEqual(names(), ['主session', '备session', '主qr', '主check', '主session', '备session'])
  assert.equal(calls[3].headers['X-Studio-Session'], 'qr-envelope')
  assert.match($('qrState').textContent, /检查手机/)
  assert.equal($('login').disabled, false)
})

test('两条线路均卡住时超时中止，手动检测也不自动取码', async t => {
  const { $, calls, names, tick } = await open(t, stall, stall, offline, offline)
  await tick(6500)
  assert.ok(calls.every(call => call.signal.aborted))
  assert.equal($('connectionTest').hidden, false)
  assert.equal($('login').disabled, false)
  await $('connectionTest').onclick()
  await tick(30000)
  assert.deepEqual(names(), ['主session', '备session', '主session', '备session'])
  assert.match($('connectionResult').textContent, /两条扫码线路都未连通/)
})

test('选线中离开页面会取消两条探测，迟到的匿名响应不会取码', async t => {
  const late = Promise.withResolvers()
  const { calls, names, tick } = await open(t, stall, () => late.promise, () => reply({}))
  document.dispatchEvent(new Event('pagehide'))
  assert.ok(calls[0].signal.aborted && calls[1].signal.aborted)
  late.resolve(online())
  await tick(30000)
  assert.deepEqual(names(), ['主session', '备session'])
  assert.ok(calls.every(call => !call.headers['X-Studio-Session'] && !call.headers['X-Studio-User']))
})

test('仅首次取码未显示且网络失败时另选一条线路，新流程不复用标签标识', async t => {
  const { $, calls, names } = await open(t, online, stall, offline, online, qr)
  assert.deepEqual(names(), ['主session', '备session', '主qr', '备session', '备qr'])
  assert.notEqual(calls[2].headers['X-Studio-Tab'], calls[4].headers['X-Studio-Tab'])
  assert.equal(calls[4].headers['X-Studio-Session'], undefined)
  assert.match($('qrState').textContent, /备用线路/)
})
