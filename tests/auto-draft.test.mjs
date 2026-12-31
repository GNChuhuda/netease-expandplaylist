import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import 'fake-indexeddb/auto'
import { DraftConflict, draftId, openAutoDraft, purgeExpiredDrafts } from '../web/auto-draft.mjs'
import { readDraft, serializeDraft } from '../web/drafts.mjs'
import { createSelection } from '../web/selection.mjs'

const alice = randomBytes(32).toString('hex')
const bob = randomBytes(32).toString('hex')
const user = { id: 78235016 }
const sources = [{ id: 372408862, count: 1 }, { id: 892930074, count: 1 }]
const id = draftId({ mode: 'custom', source: sources[0] })
const idB = draftId({ mode: 'custom', source: sources[1] })
const title = '风里的私人歌单'
const songs = [{ id: 536791268 }]
const selection = createSelection({ songs, albums: [], originalCount: 1 }, [songs[0].id])
const text = await serializeDraft({ user, mode: 'custom', source: sources[0], name: title, cache: { selection } })
const version = changes => JSON.stringify({ ...JSON.parse(text), ...changes })
const songListB = version({ sourceIds: [sources[1].id] })
const readText = async (handle, key = id) => (await handle.read(key)).text()

test.beforeEach(() => { globalThis.indexedDB = new IDBFactory() })

async function tab(t, secret = alice) {
  const handle = await openAutoDraft(secret)
  t.after(() => handle.close())
  return handle
}

// Inspect the records directly, without relying on the app's decryption path.
async function records(storeName = 'drafts', replace, schema) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('shiyin-local-drafts', schema)
    request.onupgradeneeded = () => request.result.createObjectStore('drafts').createIndex('updated', 'updated')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, replace ? 'readwrite' : 'readonly')
      const store = tx.objectStore(storeName)
      if (replace) store.put(replace.row, replace.slot)
      const keys = store.getAllKeys()
      const rows = store.getAll()
      tx.oncomplete = () => resolve(rows.result.map((row, i) => ({ slot: keys.result[i], row })))
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

// Build the actual v1 database and its account-bound ciphertext. No new
// storage functions participate in creating this compatibility fixture.
async function legacy(updated, disabled = false) {
  const bytes = Buffer.from(alice, 'hex')
  const slot = await crypto.subtle.digest('SHA-256', bytes)
  const revision = crypto.randomUUID()
  let row = { disabled, revision }
  if (!disabled) {
    const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt'])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const additionalData = Buffer.from(JSON.stringify(['shiyin-local-v1', updated, revision]))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, Buffer.from(text))
    row = { updated, revision, iv, data }
  }
  await records('drafts', { slot, row }, 1)
  return row
}

test('缺少密钥或格式无效时不开库，浏览器禁止存储时不会降级为明文保存', async t => {
  for (const key of [undefined, null, 123, {}, '', 'a'.repeat(63), 'x'.repeat(64), '0'.repeat(65)]) {
    await assert.rejects(openAutoDraft(key), /暂不可用/)
  }
  assert.deepEqual(await indexedDB.databases(), [])
  t.mock.method(indexedDB, 'open', () => { throw new DOMException('blocked', 'SecurityError') })
  await assert.rejects(openAutoDraft(alice), { name: 'SecurityError' })
})

test('旧版单份草稿保留原始时间，新增其他歌单不重写它，原歌单第一次编辑后升级且只保留一份', async t => {
  const updated = Date.now() - 7 * 86400000
  const original = await legacy(updated)
  const a = await tab(t)
  assert.equal(a.list()[0].updated, updated)
  const recovered = await readDraft({ file: await a.read(id), user, playlists: sources })
  assert.deepEqual(recovered.selectedIds, [songs[0].id])
  await a.save(songListB)
  assert.deepEqual((await records()).find(x => !Array.isArray(x.slot)).row, original)
  const b = await tab(t)
  assert.deepEqual(b.list().map(d => d.id), [idB, id])
  assert.equal(await readText(b), text)
  assert.equal((await records('bodies')).length, 1)
  const edited = version({ name: '修改后的名字' })
  await b.save(edited)
  await assert.rejects(a.save(text), DraftConflict)
  const reopened = await tab(t)
  assert.equal(reopened.list().length, 2)
  assert.equal(await readText(reopened), edited)
  assert.equal(await readText(reopened, idB), songListB)
  assert.ok((await records()).every(x => Array.isArray(x.slot)))
  assert.equal((await records('bodies')).length, 2)
})

test('浏览器时钟精度不足时，重新登录仍按同一页最后编辑的歌单排序', async t => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const a = await tab(t)
  await a.save(text)
  await a.save(songListB)
  assert.deepEqual((await tab(t)).list().map(d => d.id), [idB, id])
  await a.save(text)
  assert.deepEqual((await tab(t)).list().map(d => d.id), [id, idB])
})

test('旧版关闭偏好在升级后继续生效，主动开启后才能保存', async t => {
  await legacy(Date.now(), true)
  const a = await tab(t)
  assert.equal(a.disabled, true)
  await assert.rejects(a.save(text), DraftConflict)
  await a.setDisabled(false)
  await a.save(text)
  assert.equal(await readText(await tab(t)), text)
})

test('不同歌单、模式和融合来源顺序独立，改名及调权只更新原位置', async t => {
  const a = await tab(t)
  const ab = sources.map(s => s.id)
  const weighted = { mode: 'fusion', sourceIds: ab, operation: 'weighted', weights: [30, 70] }
  for (const data of [text, songListB, version({ mode: 'discover' }), version(weighted),
    version({ ...weighted, sourceIds: ab.slice().reverse() }),
    version({ ...weighted, operation: 'mix', weights: [1, 1] })]) await a.save(data)
  const changed = version({ ...weighted, name: '改名', weights: [45, 55] })
  await a.save(changed)
  const b = await tab(t)
  assert.equal(b.list().length, 6)
  const token = draftId({ mode: 'fusion', source: { fusion: { sources, ...weighted } } })
  assert.equal(await readText(b, token), changed)
  await b.remove(token)
  assert.equal((await records()).length, 5)
  assert.equal((await records('bodies')).length, 5)
  assert.equal(await readText(b), text)
})

test('同一歌单的不同账号草稿彼此隔离，互换密文后拒绝解密', async t => {
  const a = await tab(t)
  await a.save(text)
  const updated = a.list()[0].updated
  a.close()
  const [original] = await records('bodies')
  const b = await tab(t, bob)
  assert.deepEqual(b.list(), [])
  await assert.rejects(b.read(id))
  const songB = version({ name: '另一份选歌' })
  await b.save(songB)
  const reopened = await tab(t)
  assert.equal(reopened.list()[0].updated, updated)
  assert.equal(await readText(reopened), text)
  assert.equal(await readText(b), songB)
  const rows = await records('bodies')
  assert.equal(rows.length, 2)
  const other = rows.find(({ slot }) => indexedDB.cmp(slot, original.slot) !== 0)
  assert.notEqual(other.slot[1], original.slot[1])
  await records('bodies', { slot: other.slot, row: original.row })
  await assert.rejects((await tab(t, bob)).read(id), { name: 'OperationError' })
  assert.equal(await readText(reopened), text)
})

test('摘要、正文和索引不暴露原始密钥、账号、歌单和曲目，每次保存的摘要与正文各用独立 IV', async t => {
  const a = await tab(t)
  const seen = new Set()
  const snapshots = []
  for (let i = 0; i < 2; i++) {
    await a.save(text)
    const [header] = await records()
    const [body] = await records('bodies')
    assert.deepEqual(header.slot, body.slot)
    assert.deepEqual(Object.keys(header.row).sort(), ['data', 'iv', 'revision', 'updated'])
    assert.deepEqual(Object.keys(body.row).sort(), ['data', 'iv'])
    assert.equal(body.row.data.byteLength, Buffer.byteLength(text) + 16)
    for (const { slot, row } of [header, body]) {
      assert.equal(slot[0].byteLength, 32)
      assert.equal(row.iv.byteLength, 12)
      seen.add(Buffer.from(row.iv).toString('hex'))
      const raw = Buffer.concat([Buffer.from(slot[0]), Buffer.from(slot[1]), Buffer.from(row.iv),
        Buffer.from(row.data), Buffer.from(JSON.stringify(row))])
      for (const value of [alice, Buffer.from(alice, 'hex'), title, String(user.id), String(sources[0].id),
        String(songs[0].id), 'selectedIds', 'sourceIds', 'custom']) assert.equal(raw.includes(value), false)
    }
    snapshots.push(header)
  }
  assert.equal(seen.size, 4)
  assert.deepEqual(snapshots[0].slot, snapshots[1].slot)
  assert.notDeepEqual(snapshots[0].row.data, snapshots[1].row.data)
  assert.notEqual(snapshots[0].row.revision, snapshots[1].row.revision)
})

test('登录及列出草稿仅读摘要，选中后才读对应正文', async t => {
  const a = await tab(t)
  await a.save(version({ songs: ['x'.repeat(1024 * 1024)] }))
  await a.save(songListB)
  const reads = []
  for (const method of ['get', 'getAll', 'openCursor']) {
    const original = IDBObjectStore.prototype[method]
    t.mock.method(IDBObjectStore.prototype, method, function (...args) {
      if (this.name === 'bodies') reads.push(method)
      return original.apply(this, args)
    })
  }
  const b = await tab(t)
  assert.equal(b.list().length, 2)
  assert.ok(JSON.stringify(b.list()).length < 2048)
  assert.deepEqual(reads, [])
  assert.equal(await readText(b, idB), songListB)
  assert.deepEqual(reads, ['get'])
})

test('篡改摘要或正文只影响对应草稿，损坏的草稿可以单独清除', async t => {
  const a = await tab(t)
  await a.save(text)
  const [header] = await records()
  const [body] = await records('bodies')
  await a.save(songListB)
  const changes = [
    row => { new Uint8Array(row.data)[0] ^= 1 },
    row => { row.iv[0] ^= 1 },
    row => { row.updated++ },
    row => { row.revision = crypto.randomUUID() },
  ]
  for (const change of changes.slice(0, 2)) {
    const copy = structuredClone(body)
    change(copy.row)
    await records('bodies', copy)
    const reopened = await tab(t)
    await assert.rejects(reopened.read(id), { name: 'OperationError' })
    assert.equal(await readText(reopened, idB), songListB)
  }
  await records('bodies', body)
  for (const change of changes) {
    const copy = structuredClone(header)
    change(copy.row)
    await records('drafts', copy)
    const reopened = await tab(t)
    const broken = reopened.list().find(d => d.damaged)
    assert.ok(broken)
    await assert.rejects(reopened.read(broken.id))
    assert.equal(await readText(reopened, idB), songListB)
  }
  const current = await tab(t)
  await current.remove(current.list().find(d => d.damaged).id)
  assert.equal((await records()).length, 1)
  assert.equal((await records('bodies')).length, 1)
  assert.equal(await readText(current, idB), songListB)
})

test('同一账号内各草稿分别过期，满 30 天同时清理摘要与正文，保留未过期进度和关闭偏好', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const a = await tab(t)
  const disabled = await tab(t, bob)
  await a.save(text)
  await disabled.setDisabled(true)
  now += 30 * 86400000 - 1
  await a.save(songListB)
  assert.equal(await readText(a), text)
  await purgeExpiredDrafts()
  assert.equal((await records()).length, 3)
  now++
  assert.deepEqual(a.list().map(d => d.id), [idB])
  await assert.rejects(a.read(id), /过期/)
  await purgeExpiredDrafts()
  assert.equal((await records()).length, 2)
  assert.equal((await records('bodies')).length, 1)
  assert.equal(await readText(await tab(t), idB), songListB)
  assert.equal((await tab(t, bob)).disabled, true)
  await assert.rejects(a.save(text), DraftConflict)
})

test('关闭自动保存会移除当前账号全部密文，旧标签页不能覆盖，重新开启后只能保存新内容', async t => {
  const a = await tab(t)
  await a.save(text)
  await a.save(songListB)
  const stale = await tab(t)
  await a.setDisabled(true)
  const [{ row }] = await records()
  assert.deepEqual(Object.keys(row).sort(), ['disabled', 'revision'])
  assert.equal((await records('bodies')).length, 0)
  const reopened = await tab(t)
  assert.equal(reopened.disabled, true)
  assert.deepEqual(reopened.list(), [])
  await assert.rejects(reopened.read(id))
  await assert.rejects(reopened.save(songListB), DraftConflict)
  await assert.rejects(stale.read(id), DraftConflict)
  await assert.rejects(stale.save(text), DraftConflict)
  await assert.rejects(stale.remove(idB), DraftConflict)
  await reopened.setDisabled(false)
  assert.equal(reopened.disabled, false)
  await assert.rejects(stale.save(songListB), DraftConflict)
  await reopened.save(text)
  assert.equal(await readText(await tab(t)), text)
})

test('多个标签同时编辑不同歌单都能成功，编辑同一份时仅一个成功，旧版本不能覆盖或复活已清除的草稿', async t => {
  const tabs = [await tab(t), await tab(t)]
  await Promise.all([tabs[0].save(text), tabs[1].save(songListB)])
  const editors = [await tab(t), await tab(t)]
  assert.equal(editors[0].list().length, 2)
  const changes = [version({ name: '来自甲' }), version({ name: '来自乙' })]
  const results = await Promise.allSettled(editors.map((a, i) => a.save(changes[i])))
  const winner = results.findIndex(result => result.status === 'fulfilled')
  assert.ok(winner >= 0)
  assert.ok(results[1 - winner].reason instanceof DraftConflict)
  await assert.rejects(editors[1 - winner].remove(id), DraftConflict)
  const latest = await tab(t)
  assert.equal(await readText(latest), changes[winner])
  await latest.remove(id)
  await assert.rejects(editors[winner].save(text), DraftConflict)
  assert.equal(await readText(await tab(t), idB), songListB)
})
