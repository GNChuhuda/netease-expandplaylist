import test from 'node:test'
import assert from 'node:assert/strict'
import { accountTag, matchesAccount, serializeDraft, readDraft } from '../web/drafts.mjs'
import { createDiscovery } from '../web/discovery.mjs'
import { createSelection } from '../web/selection.mjs'

const user = { id: 731908645, name: '不应导出昵称', session: '不应导出登录凭据' }
const source = { id: 70, name: '不应导出来源名', count: 1 }
const playlists = [source, { id: 80, count: 2 }, { id: 90, count: 6 }]
const song = id => ({
  id, name: '曲目' + id, album: '专辑' + id, albumId: id, artist: '歌手' + id,
  artists: [{ id, name: '歌手' + id }], cover: 'https://private.invalid/', secret: '未列入允许的字段',
})
const ids = songs => songs.map(s => s.id)
const data = () => ({
  originals: [song(1)], evidence: [{ seedId: 1, sourceId: 1, kind: 'similar',
    songs: Array.from({ length: 36 }, (_, i) => song(101 + i)) }],
})
const parse = (json, options) => readDraft({ file: new Blob([json]), user, playlists, ...options })
const save = (state, item = source) => serializeDraft({
  user, mode: item.fusion ? 'fusion' : 'discover', source: item,
  cache: { discovery: state }, name: '我的草稿', public: true, target: { id: 998 },
})

test('本机文件使用每次独立的账号校验标识，不含登录凭据、历史、预查、未选来源或写入目标', async () => {
  const tag = await accountTag(user)
  assert.deepEqual(tag, await accountTag(user, tag.salt))
  assert.notEqual(tag.digest, (await accountTag(user)).digest)
  assert.equal(await matchesAccount({ id: String(user.id) }, tag), true)
  assert.equal(await matchesAccount({ id: 999 }, tag), false)
  assert.equal(await matchesAccount(null, tag), false)
  assert.equal(await matchesAccount(user, {}), false)
  const state = createDiscovery(data(), { preferences: { limit: 10 }, exclusions: { songIds: new Set([101]) } })
  state.setManual(new Set([102]), new Set())
  state.markDisplayed()
  state.toggle(state.batch[1], true)
  await state.prefetch({ api: assert.fail, delay: 0 })
  const text = await save(state)
  assert.doesNotMatch(text, /731908645|不应导出|private\.invalid|未列入允许|曲目101|曲目102|曲目120|target|public|exclusions|songIds|filter|session/)
  const input = JSON.parse(text)
  assert.equal(input.songs.length, 10)
  assert.deepEqual(input.sourceIds, [70])
  const draft = await parse(text)
  assert.equal(draft.name, '我的草稿')
  assert.equal(draft.sources[0], source)
  assert.equal(draft.selectedCount, 1)
  assert.equal(draft.picked[0].id, state.batch[1].id)
  await assert.rejects(parse(text, { user: { id: 888 } }), /账号/)
  await assert.rejects(parse(text, { playlists: [] }), /来源歌单/)
})

test('自选草稿只按新结果中的编号恢复勾选和专辑视图，不保存搜索或曲目信息', async () => {
  const result = { songs: [song(1), song(2), song(3)], originalCount: 1, albums: [] }
  const selection = createSelection(result)
  const options = { user, mode: 'custom', source, cache: { selection, albumTypes: ['ost', 'live'],
    pickerView: { view: 'albums', query: '不要导出' } } }
  await assert.rejects(serializeDraft(options), /勾选/)
  selection.setMany([song(1), song(3)], true)
  const json = await serializeDraft(options)
  assert.doesNotMatch(json, /曲目|不要导出|不应导出|专辑/)
  const draft = await parse(json)
  assert.equal(draft.view, 'albums')
  assert.deepEqual(draft.albumTypes, ['ost', 'live'])
  const restored = createSelection({ ...result, songs: [song(2), song(3), song(4)] }, draft.selectedIds)
  assert.deepEqual(ids(restored.list('selected')), [3])
  restored.toggle(song(4))
  assert.deepEqual(ids(restored.selectedResult().songs), [3, 4])
})

test('恢复旧批次、勾选顺序、按批已选数、下一批偏好。取消勾选和换批后再次导出不重复推荐', async () => {
  const state = createDiscovery(data(), { preferences: { limit: 10, balanced: true, recentPercent: 85 } })
  state.markDisplayed()
  const first = ids(state.batch)
  assert.ok(state.next())
  state.markDisplayed()
  const second = ids(state.batch)
  state.toggle(state.batch[3], true)
  state.goToBatch(1)
  state.toggle(state.batch[2], true)
  state.includeOriginals = true
  state.queueSettings({ profile: 'gems', lowPercent: 65 }, { artistIds: new Set([999999]) })
  const draft = await parse(await save(state))
  assert.equal(draft.preferences.lowPercent, 65)
  const restored = createDiscovery(data(), { draft, preferences: draft.preferences })
  assert.equal(restored.latestNumber, 2)
  assert.equal(restored.number, 1)
  assert.equal(restored.balancePreferences.recentPercent, 85)
  assert.deepEqual(ids(restored.batch), first)
  assert.equal(restored.pickedInBatch(1), 1)
  assert.equal(restored.pickedInBatch(2), 1)
  assert.deepEqual(ids(restored.selectedResult().songs), [1, second[3], first[2]])
  assert.ok(restored.next())
  assert.deepEqual(ids(restored.batch), second)
  restored.toggle(song(first[2]), false)
  assert.equal(restored.pickedInBatch(1), 0)
  assert.equal(restored.profile, 'default')
  assert.ok(restored.next())
  assert.equal(restored.profile, 'gems')
  assert.equal(restored.balancePreferences.lowPercent, 65)
  assert.equal(restored.number, 3)
  assert.ok(restored.batch.every(s => ![...first, ...second].includes(s.id)))
  restored.toggle(restored.batch[0], true)
  const again = await parse(await save(restored))
  assert.equal(again.batches.length, 3)
  assert.deepEqual(again.selectedIds, [second[3], restored.batch[0].id])
})

test('保留已经不在列表里的主动勾选，剔除后来成为原曲或不可用的编号', async () => {
  const state = createDiscovery(data(), { preferences: { limit: 10 } })
  state.markDisplayed()
  const [one, two, three] = state.batch
  for (const song of [one, two, three]) state.toggle(song, true)
  state.setManual(new Set([one.id]), new Set())
  assert.ok(!state.batch.some(s => s.id === one.id))
  const draft = await parse(await save(state))
  const updated = { ...data(), originals: [song(1), two], unavailableIds: [three.id] }
  const restored = createDiscovery(updated, { draft, preferences: draft.preferences })
  assert.deepEqual(ids(restored.selectedResult().songs), [one.id])
  assert.equal(restored.pickedInBatch(1), 0)
  assert.ok(restored.next())
  assert.ok(!restored.batch.some(s => s.id === one.id))
})

test('融合草稿按既定顺序匹配当前歌单，恢复混合和加权方式，拒绝缺失来源及非法权重', async () => {
  const state = createDiscovery(data())
  state.toggle(state.batch[0], true)
  const sources = playlists.slice().reverse()
  for (const operation of ['mix', 'weighted']) {
    const weights = operation === 'mix' ? [1, 1, 1] : [20, 65.5, 14.5]
    const json = await save(state, { fusion: { sources, operation, weights } })
    const draft = await parse(json)
    assert.equal(draft.mode, 'fusion')
    assert.deepEqual(draft.sources, sources)
    assert.deepEqual(draft.weights, weights)
    assert.equal(draft.operation, operation)
    await assert.rejects(parse(json, { playlists: playlists.slice(1) }), /来源歌单/)
    const altered = JSON.parse(json)
    altered.weights[2] = 0
    await assert.rejects(parse(JSON.stringify(altered)), /格式/)
  }
})

test('拒绝无效、大文件、伪造编号与重复批次。导入字段不能启用账号过滤、写入或加载外部图片', async () => {
  await assert.rejects(parse('not-json'), /格式/)
  await assert.rejects(parse('{}'), /格式/)
  await assert.rejects(readDraft({ file: { size: 10 * 1024 * 1024 + 1, text: assert.fail } }), /10 MB/)
  const state = createDiscovery(data())
  state.toggle(state.batch[0], true)
  const value = JSON.parse(await save(state))
  for (const replacement of [
    { version: 99 }, { sourceIds: [70, 70] }, { selectedIds: [0] }, { selectedIds: [999] },
    { selectedIds: ['123'] }, { number: 4 }, { batches: value.batches.concat(value.batches) },
    { preferences: { ...value.preferences, profile: 'constructor' } },
  ]) await assert.rejects(parse(JSON.stringify({ ...value, ...replacement })), /格式/)
  value.preferences.filters = { heard: true }
  value.songs[0].cover = 'https://private.invalid/'
  value.target = 8712
  value.public = true
  const draft = await parse(JSON.stringify(value))
  assert.ok(!('filters' in draft.preferences || 'public' in draft || 'target' in draft || 'cover' in draft.picked[0]))
})
