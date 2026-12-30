import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import 'fake-indexeddb/auto'
import { DraftConflict, openAutoDraft, purgeExpiredDrafts } from '../web/auto-draft.mjs'

const alice = randomBytes(32).toString('hex')
const bob = randomBytes(32).toString('hex')
const text = JSON.stringify({ name: '风里的私人歌单', selectedIds: [536791268], number: 9 })
const readText = async handle => (await handle.read()).text()

test.beforeEach(() => { globalThis.indexedDB = new IDBFactory() })

async function tab(t, secret = alice) {
  const handle = await openAutoDraft(secret)
  t.after(() => handle.close())
  return handle
}

// Inspect the records directly, without relying on the app's decryption path.
async function records(replace) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('shiyin-local-drafts')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', replace ? 'readwrite' : 'readonly')
      const store = tx.objectStore('drafts')
      if (replace) store.put(replace.row, replace.slot)
      const keys = store.getAllKeys()
      const rows = store.getAll()
      tx.oncomplete = () => resolve(rows.result.map((row, i) => ({ slot: keys.result[i], row })))
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

test('缺少密钥或格式无效时不开库，浏览器禁止存储时不会降级为明文保存', async t => {
  for (const key of [undefined, null, 123, {}, '', 'a'.repeat(63), 'x'.repeat(64), '0'.repeat(65)]) {
    await assert.rejects(openAutoDraft(key), /暂不可用/)
  }
  assert.deepEqual(await indexedDB.databases(), [])
  t.mock.method(indexedDB, 'open', () => { throw new DOMException('blocked', 'SecurityError') })
  await assert.rejects(openAutoDraft(alice), { name: 'SecurityError' })
})

test('关闭后同一账号可恢复，另一个账号无法读取或覆盖，复制其他账号的密文也无法解密', async t => {
  const a = await tab(t)
  assert.equal(a.updated, undefined)
  await a.save(text)
  const updated = a.updated
  a.close()
  const [original] = await records()
  const b = await tab(t, bob)
  assert.equal(b.updated, undefined)
  await assert.rejects(b.read())
  await b.save('另一份选歌')
  const reopened = await tab(t)
  assert.equal(reopened.updated, updated)
  assert.equal(await readText(reopened), text)
  assert.equal(await readText(b), '另一份选歌')
  const rows = await records()
  assert.equal(rows.length, 2)
  const other = rows.find(({ row }) => row.revision !== original.row.revision)
  await records({ slot: other.slot, row: original.row })
  await assert.rejects((await tab(t, bob)).read(), { name: 'OperationError' })
})

test('库中只留密文和必要元数据，不含原始密钥或可辨认的选歌信息，相同内容重存使用不同 IV', async t => {
  const a = await tab(t)
  await a.save(text)
  const [first] = await records()
  await a.save(text)
  const [second] = await records()
  assert.deepEqual(first.slot, second.slot)
  assert.notDeepEqual(first.row.iv, second.row.iv)
  assert.notDeepEqual(first.row.data, second.row.data)
  assert.notEqual(first.row.revision, second.row.revision)
  for (const { slot, row } of [first, second]) {
    assert.deepEqual(Object.keys(row).sort(), ['data', 'iv', 'revision', 'updated'])
    assert.equal(slot.byteLength, 32)
    assert.equal(row.iv.byteLength, 12)
    assert.equal(row.data.byteLength, Buffer.byteLength(text) + 16)
    const raw = Buffer.concat([Buffer.from(slot), Buffer.from(row.iv), Buffer.from(row.data),
      Buffer.from(JSON.stringify(row))])
    for (const value of [alice, Buffer.from(alice, 'hex'), '风里的私人歌单', '536791268', 'selectedIds'])
      assert.equal(raw.includes(value), false)
  }
})

test('密文、IV、保存时间或版本被更改时拒绝还原', async t => {
  await (await tab(t)).save(text)
  const [original] = await records()
  for (const change of [
    row => { new Uint8Array(row.data)[0] ^= 1 },
    row => { row.iv[0] ^= 1 },
    row => { row.updated++ },
    row => { row.revision = crypto.randomUUID() },
  ]) {
    const copy = structuredClone(original)
    change(copy.row)
    await records(copy)
    const reopened = await tab(t)
    await assert.rejects(reopened.read(), { name: 'OperationError' })
  }
})

test('满 30 天即不可读，清理只移除过期草稿，保留近期进度和关闭偏好', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const old = await tab(t)
  const recent = await tab(t, bob)
  const disabledKey = randomBytes(32).toString('hex')
  const disabled = await tab(t, disabledKey)
  await old.save(text)
  await disabled.reset(true)
  now += 30 * 86400000 - 1
  await recent.save('近期勾选')
  assert.equal(await readText(old), text)
  await purgeExpiredDrafts()
  assert.equal((await records()).length, 3)
  now++
  assert.equal(old.updated, undefined)
  await assert.rejects(old.read(), /过期/)
  await purgeExpiredDrafts()
  assert.equal((await records()).length, 2)
  assert.equal((await tab(t)).updated, undefined)
  assert.equal(await readText(recent), '近期勾选')
  assert.equal((await tab(t, disabledKey)).disabled, true)
  await assert.rejects(old.save('过期页面的编辑'), DraftConflict)
})

test('关闭自动保存会移除密文，旧标签页不能恢复、覆盖或重新开启，主动开启后只保存新内容', async t => {
  const a = await tab(t)
  await a.save(text)
  const stale = await tab(t)
  await a.reset(true)
  const [{ row }] = await records()
  assert.deepEqual(Object.keys(row).sort(), ['disabled', 'revision'])
  const reopened = await tab(t)
  assert.equal(reopened.disabled, true)
  assert.equal(reopened.updated, undefined)
  await assert.rejects(reopened.read())
  await assert.rejects(reopened.save('不可写入'), DraftConflict)
  await assert.rejects(stale.read(), DraftConflict)
  await assert.rejects(stale.save(text), DraftConflict)
  await assert.rejects(stale.reset(), DraftConflict)
  await reopened.reset(false)
  assert.equal(reopened.disabled, false)
  await assert.rejects(reopened.read())
  await reopened.save('重新开启')
  assert.equal(await readText(await tab(t)), '重新开启')
})

test('多个标签同时保存只有一个成功，落后版本不能覆盖、清空或复活已清除的进度', async t => {
  const tabs = [await tab(t), await tab(t)]
  const changes = ['来自甲', '来自乙']
  const results = await Promise.allSettled(tabs.map((a, i) => a.save(changes[i])))
  const winner = results.findIndex(result => result.status === 'fulfilled')
  assert.ok(winner >= 0)
  assert.ok(results[1 - winner].reason instanceof DraftConflict)
  await assert.rejects(tabs[1 - winner].reset(), DraftConflict)
  const latest = await tab(t)
  assert.equal(await readText(latest), changes[winner])
  await latest.reset()
  await assert.rejects(tabs[winner].save('过时的修改'), DraftConflict)
  assert.equal((await tab(t)).updated, undefined)
})
