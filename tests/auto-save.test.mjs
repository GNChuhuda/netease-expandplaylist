import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setImmediate as tick } from 'node:timers/promises'
import { parseHTML } from 'linkedom'
import 'fake-indexeddb/auto'
import { createSelection } from '../web/selection.mjs'
import { createDiscovery } from '../web/discovery.mjs'
import { openAutoDraft } from '../web/auto-draft.mjs'

const { document } = parseHTML(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'))
const $ = id => document.getElementById(id)
globalThis.document = document
globalThis.window = { addEventListener() {} }
$('modal').showModal = () => { $('modal').open = true }
$('modal').close = () => { $('modal').open = false }
const { bindAutoSave } = await import('../web/auto-save.mjs')
const { discardDialog } = await import('../web/ui.mjs')
const alice = { id: 23 }, bob = { id: 31 }
const source = { id: 410, name: '示例歌单', count: 2 }
const second = { id: 411, name: '海边 <em>夜曲</em>', count: 2 }
const key = randomBytes(32).toString('hex')
const other = randomBytes(32).toString('hex')
const songs = [{ id: 55 }, { id: 66 }]
const status = () => $('autoStatus').textContent
async function waitFor(check) {
  const end = Date.now() + 3000
  while (!check() && Date.now() < end) await tick()
  assert.ok(check(), status() + ' ' + $('content').textContent)
}
const until = pattern => waitFor(() => pattern.test(status()))
function custom(item, ids = []) {
  const selection = createSelection({ songs, albums: [], originalCount: 2 }, ids)
  return { mode: 'custom', cache: { selection, pickerView: {
    kind: 'original', view: 'songs', pages: { songs: 2 },
  } }, selection, source: item, name: '海边小曲' }
}
function discover(sources, operation, weights, draft) {
  const item = operation ? { ...sources[0], fusion: { sources, operation, weights } } : sources[0]
  const candidates = [72, 73].map(id => ({ id, name: '候选' + id, albumId: id }))
  const selection = createDiscovery({ originals: [{ id: 1, name: '原曲' }], evidence: [
    { kind: 'similar', seedId: 1, sourceId: 1, songs: candidates },
  ] }, { draft })
  if (!draft) selection.toggle(selection.batch[0], true)
  return { mode: operation ? 'fusion' : 'discover', cache: { discovery: selection },
    selection, source: item, name: '海边小曲' }
}
async function entries(count) {
  assert.equal($('draftList').hidden, false)
  $('draftList').click()
  const rows = () => [...$('content').querySelectorAll('.draft-entry')]
  await waitFor(() => rows().length === count)
  return rows()
}
async function resumeRow(row, restored) {
  const before = restored.length
  row.querySelector('[data-resume]').click()
  await waitFor(() => restored.length === before + 1)
  return restored.at(-1)
}
function setup(t) {
  globalThis.indexedDB = new IDBFactory()
  t.mock.method(globalThis, 'fetch', assert.fail)
  const view = { ...custom(source), visible: true, library: [source, second] }
  const restored = []
  const ui = bindAutoSave({
    current: () => view,
    restore(draft) {
      restored.push(draft)
      const next = draft.mode === 'custom' ? custom(draft.sources[0], draft.selectedIds)
        : discover(draft.sources, draft.operation, draft.weights, draft)
      Object.assign(view, next, { name: draft.name })
    },
  })
  t.after(() => { ui.signIn(null); discardDialog() })
  return {
    selection: view.selection, view, ui, restored,
    async login(user = alice, secret = key) {
      discardDialog()
      ui.signIn(user, secret)
      await ui.ready
    },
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
    saved = store.list().length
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
  view.selection.toggle(songs[1], false)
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

test('快速切换两个歌单，即使拟用同一个新歌单名，仍能分别恢复和取消最后一首', async t => {
  const { view, ui, login, restored } = setup(t)
  await login()
  // Switch before the first serialization completes. Neither queued snapshot
  // may consume the other playlist's state or replace its pending write.
  view.selection.toggle(songs[0])
  ui.edited()
  Object.assign(view, custom(second, [55, 66]))
  ui.edited()
  await until(/已自动保存/)
  await login(bob, other)
  assert.ok($('continueDraft').hidden)
  assert.ok($('draftList').hidden)
  assert.ok(!$('autoPanel').textContent.includes(source.name))
  await login()
  const rows = await entries(2)
  const first = rows.find(row => row.textContent.includes(source.name))
  const last = rows.find(row => row.textContent.includes(second.name))
  assert.match(first.textContent, /自选/)
  assert.match(first.textContent, /1\s*首/)
  assert.match(last.textContent, /2\s*首/)
  assert.equal(last.querySelector('em'), null)
  const draft = await resumeRow(first, restored)
  assert.deepEqual(draft.sources, [source])
  assert.deepEqual(draft.selectedIds, [55])
  view.selection.toggle(songs[0], false)
  ui.edited()
  await waitFor(() => !$('continueDraft').hidden && !$('continueDraft').disabled)
  await login()
  await $('continueDraft').onclick()
  assert.deepEqual(restored.at(-1).sources, [second])
  assert.deepEqual(restored.at(-1).selectedIds, [55, 66])
  const store = await openAutoDraft(key)
  assert.equal(store.list().length, 1)
  store.close()
})

test('列表中点清除只影响所选歌单，确认前可以取消，当前勾选不变', async t => {
  const { view, ui, login, restored } = setup(t)
  await login()
  view.selection.toggle(songs[0])
  ui.edited()
  await until(/已自动保存/)
  Object.assign(view, custom(second, [66]))
  ui.edited()
  await until(/已自动保存/)
  for (const confirm of [false, true]) {
    const rows = await entries(2)
    rows.find(row => row.textContent.includes(source.name)).querySelector('[data-remove]').click()
    assert.equal($('actions').lastElementChild.textContent, '确认清除')
    if (confirm) $('actions').lastElementChild.click()
    else {
      $('actions').firstElementChild.click()
      discardDialog()
    }
  }
  await waitFor(() => !/正在/.test(status()))
  assert.equal(view.selection.size, 1)
  assert.equal(view.source.id, second.id)
  await login()
  const store = await openAutoDraft(key)
  assert.equal(store.list().length, 1)
  store.close()
  await $('continueDraft').onclick()
  assert.deepEqual(restored.at(-1).sources, [second])
  assert.deepEqual(restored.at(-1).selectedIds, [66])
})

test('同一歌单自选与推荐互不覆盖，融合区分操作和来源顺序，调权只更新对应草稿', async t => {
  const { view, ui, login, restored } = setup(t)
  await login()
  const pair = [source, second]
  for (const next of [
    custom(source, [55]), discover([source]), discover(pair, 'mix', [1, 1]),
    discover(pair, 'weighted', [75, 25]), discover([second, source], 'weighted', [75, 25]),
    discover(pair, 'weighted', [65, 35]),
  ]) {
    Object.assign(view, next)
    ui.edited()
    await until(/已自动保存/)
  }
  Object.assign(view, custom(second))
  await login()
  await $('continueDraft').onclick()
  assert.deepEqual(restored.at(-1).sources, pair)
  assert.deepEqual(restored.at(-1).weights, [65, 35])
  await login()
  let rows = await entries(5)
  assert.equal(rows.filter(row => row.textContent.includes('加权')).length, 2)
  assert.equal(rows.filter(row => row.textContent.includes('混合')).length, 1)
  const recommended = await resumeRow(rows.find(row => row.textContent.includes('智能推荐')), restored)
  assert.equal(recommended.mode, 'discover')
  assert.equal(recommended.selectedCount, 1)
  rows = await entries(5)
  const customDraft = await resumeRow(rows.find(row => row.textContent.includes('自选')), restored)
  assert.equal(customDraft.mode, 'custom')
  assert.deepEqual(customDraft.selectedIds, [55])
})

test('关闭自动保存清除当前账号全部草稿，另一账号的同名歌单仍然可恢复', async t => {
  const { view, ui, login, restored } = setup(t)
  await login(bob, other)
  view.selection.toggle(songs[1])
  ui.edited()
  await until(/已自动保存/)
  await login()
  Object.assign(view, custom(source, [55]))
  ui.edited()
  await until(/已自动保存/)
  Object.assign(view, custom(second, [55, 66]))
  ui.edited()
  $('autoSave').onchange()
  $('actions').lastElementChild.click()
  await until(/已关闭/)
  await login()
  assert.equal($('autoSave').checked, false)
  assert.ok($('continueDraft').hidden)
  assert.ok($('draftList').hidden)
  const store = await openAutoDraft(key)
  assert.equal(store.list().length, 0)
  store.close()
  await login(bob, other)
  await $('continueDraft').onclick()
  assert.deepEqual(restored.at(-1).sources, [source])
  assert.deepEqual(restored.at(-1).selectedIds, [66])
})
