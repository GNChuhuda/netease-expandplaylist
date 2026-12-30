import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setImmediate as tick } from 'node:timers/promises'
import { parseHTML } from 'linkedom'
import 'fake-indexeddb/auto'
import { createSelection } from '../web/selection.mjs'
import { openAutoDraft } from '../web/auto-draft.mjs'

const { document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
const $ = id => document.getElementById(id)
globalThis.document = document
globalThis.window = { addEventListener() {} }
$('modal').showModal = () => { $('modal').open = true }
$('modal').close = () => { $('modal').open = false }
const { bindAutoSave } = await import('../web/auto-save.mjs')
const alice = { id: 23 }, bob = { id: 31 }
const source = { id: 410, name: '示例歌单', count: 2 }
const key = randomBytes(32).toString('hex')
const other = randomBytes(32).toString('hex')
const songs = [{ id: 55 }, { id: 66 }]
const status = () => $('autoStatus').textContent
async function until(pattern) {
  const end = Date.now() + 3000
  while (!pattern.test(status()) && Date.now() < end) await tick()
  assert.match(status(), pattern)
}
function setup(t) {
  globalThis.indexedDB = new IDBFactory()
  t.mock.method(globalThis, 'fetch', assert.fail)
  const selection = createSelection({ songs, albums: [], originalCount: 2 })
  const view = { mode: 'custom', cache: { selection, pickerView: {
    kind: 'original', view: 'songs', pages: { songs: 2 },
  } }, selection, source, name: '海边小曲', visible: true, library: [source] }
  const restored = []
  const ui = bindAutoSave({ current: () => view, restore: draft => restored.push(draft) })
  t.after(() => ui.signIn(null))
  return {
    selection, view, ui, restored,
    async login(user = alice, secret = key) { ui.signIn(user, secret); await ui.ready },
  }
}

test('连续勾选后立即退出，异账号不能看到草稿，同账号一键恢复最后一个快照', async t => {
  const { login, selection, ui, restored, view } = setup(t)
  await login()
  selection.toggle(songs[0])
  ui.edited()
  selection.toggle(songs[1])
  ui.edited()
  selection.toggle(songs[0])
  ui.edited()
  ui.signIn(null)
  assert.ok($('autoPanel').hidden)
  assert.equal(status(), '')
  await login(bob, other)
  assert.ok($('continueDraft').hidden)
  assert.ok($('clearDraft').hidden)
  // Observe the committed snapshot independently of the old tab's UI.
  let saved
  for (let i = 0; i < 50 && !saved; i++) {
    const store = await openAutoDraft(key)
    saved = store.updated
    store.close()
  }
  assert.ok(saved)
  await login()
  assert.equal($('continueDraft').hidden, false)
  assert.equal(restored.length, 0)
  await $('continueDraft').onclick()
  assert.deepEqual(restored[0].selectedIds, [66])
  assert.equal(restored[0].name, view.name)
  assert.equal(restored[0].kind, 'original')
  assert.equal(restored[0].page, 2)
  selection.toggle(songs[1], false)
  ui.edited()
  await until(/勾选后加密/)
  await login()
  assert.ok($('continueDraft').hidden)
})

test('关闭并清除优先于未完成的写入，取消关闭不生效，偏好按账号隔离', async t => {
  const { login, selection, ui } = setup(t)
  await login()
  selection.toggle(songs[0])
  ui.edited()
  $('autoSave').onchange()
  $('actions').firstElementChild.click()
  await until(/已自动保存/)
  selection.toggle(songs[1])
  ui.edited()
  $('autoSave').onchange()
  $('actions').lastElementChild.click()
  await until(/已关闭/)
  await login(bob, other)
  assert.equal($('autoSave').checked, true)
  await login()
  assert.equal($('autoSave').checked, false)
  assert.ok($('continueDraft').hidden)
  ui.edited()
  await login()
  assert.ok($('continueDraft').hidden)
  $('autoSave').onchange()
  await until(/已自动保存/)
  $('clearDraft').onclick()
  $('actions').lastElementChild.click()
  await until(/勾选后加密/)
  assert.equal(selection.size, 2)
  ui.render()
  await login()
  assert.ok($('continueDraft').hidden)
  assert.equal($('autoSave').checked, true)
})

test('存储失败保留旧版本，恢复前重查来源，取消等待或切换账号时丢弃迟到结果', async t => {
  const { login, selection, view, ui, restored } = setup(t)
  await login()
  selection.toggle(songs[0])
  ui.edited()
  await until(/已自动保存/)
  const encrypt = t.mock.method(crypto.subtle, 'encrypt', async () => { throw new Error('模拟失败') })
  selection.toggle(songs[1])
  ui.edited()
  await until(/未能保存/)
  encrypt.mock.restore()
  view.library = []
  await login()
  await $('continueDraft').onclick()
  assert.match(status(), /无法恢复/)
  view.library = [source]
  const reading = $('continueDraft').onclick()
  $('actions').firstElementChild.click()
  await reading
  const late = $('continueDraft').onclick()
  await login(bob, other)
  await late
  assert.equal(restored.length, 0)
  await login()
  await $('continueDraft').onclick()
  assert.deepEqual(restored[0].selectedIds, [55])
  await login(alice, '')
  assert.ok($('autoSave').disabled)
  assert.match(status(), /无法启用加密存储/)
})
