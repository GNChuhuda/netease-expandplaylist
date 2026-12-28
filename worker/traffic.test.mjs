import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { handleWorker } from './index.mjs'
import { allowRequest } from './traffic.mjs'

test('频繁刷新二维码会被短暂限制，不会阻止查询或退出', async (t) => {
  let time = 60000
  t.mock.method(Date, 'now', () => time)
  const tab = randomUUID()
  const headers = new Headers()
  for (let i = 0; i < 6; i++)
    assert.equal(await allowRequest('qr', headers, tab), true)
  assert.equal(await allowRequest('qr', headers, tab), false)
  assert.equal(await allowRequest('check', headers, tab), true)
  assert.equal(await allowRequest('logout', headers, tab), true)
  assert.equal(await allowRequest('qr', headers, randomUUID()), true)
  time += 60000
  assert.equal(await allowRequest('qr', headers, tab), true)
})

test('同一来源频繁打开新页面触发限流，其他来源不受影响', async (t) => {
  t.mock.method(Date, 'now', () => 180000)
  const headers = new Headers({ 'cf-connecting-ip': '192.0.2.1' })
  for (let i = 0; i < 18; i++)
    assert.equal(await allowRequest('qr', headers, randomUUID()), true)
  assert.equal(await allowRequest('qr', headers, randomUUID()), false)
  headers.set('cf-connecting-ip', '192.0.2.2')
  assert.equal(await allowRequest('qr', headers, randomUUID()), true)
})

test('过大的请求直接拒绝，刷码限流时不访问上游', async (t) => {
  t.mock.method(Date, 'now', () => 300000)
  const origin = 'https://gnchuhuda.github.io'
  const tab = randomUUID()
  const env = { SESSION_KEY: randomBytes(32).toString('hex') }
  let calls = 0
  const api = {
    login_qr_key: () => {
      calls++
      return { status: 200, body: { code: 200, data: { unikey: 'test' } } }
    },
    login_qr_create: () => ({
      status: 200, body: { code: 200, data: { qrimg: 'data:image/png;base64,AA==' } },
    }),
  }
  const post = (body) => handleWorker(new Request('https://worker.example/api/qr', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-studio-tab': tab },
    body,
  }), env, api)
  assert.equal((await post(JSON.stringify({ a: '曲'.repeat(6000) }))).status, 413)
  assert.equal(calls, 0)
  for (let i = 0; i < 6; i++) assert.equal((await post('{}')).status, 200)
  assert.equal((await post('{}')).status, 429)
  assert.equal(calls, 6)
})
