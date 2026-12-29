import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeResume, readResume, inspectPlan, appendMissing } from '../web/resume.mjs'

const user = { id: 81123965, name: '私人昵称', session: '未授权凭证' }
const target = { id: 7, name: '现有歌单', private: false, ids: [31, 1, 8] }
const songIds = [9, 8, 2, 1, 6]
const open = value => readResume({ file: new Blob([JSON.stringify(value)]), user })
const inspect = (record = target, ids = songIds) =>
  inspectPlan({ api: async () => record, id: 7, songIds: ids })
const sequence = n => Array.from({ length: n }, (_, i) => i + 1)

test('续写文件仅保留目标与计划编号及随机账号标签，不信任文件中的身份或写入进度', async () => {
  const args = { user, ...target, songIds, written: 2, confirm: true, private: true }
  const text = await encodeResume(args)
  assert.doesNotMatch(text, /私人|昵称|未授权|现有歌单|confirm|private|session|written/)
  const value = JSON.parse(text)
  assert.deepEqual(Object.keys(value).sort(), ['format', 'id', 'owner', 'songIds', 'version'])
  assert.deepEqual(Object.keys(value.owner).sort(), ['digest', 'salt'])
  assert.equal(JSON.stringify(value).includes(':"' + user.id + '"'), false)
  assert.notEqual(text, await encodeResume(args))
  assert.deepEqual(await open(value), { id: 7, songIds })
  for (const other of [undefined, { id: 2103 }])
    await assert.rejects(readResume({ user: other, file: new Blob([text]) }), /账号/)
  for (const extra of [
    { owner: { ...value.owner, extra: true } }, { owner: {} }, { version: 2 },
    { format: 'shiyin-draft' }, { confirm: true }, { name: '伪造歌单' },
    { written: 3 }, { private: true }, { missing: [4] }, { id: '7' },
    { songIds: [1, 1] }, { songIds: [] }, { songIds: null },
  ]) await assert.rejects(open({ ...value, ...extra }))
})

test('文件大小在读取前检查，拒绝损坏 JSON、无效编号、空位和重复计划', async () => {
  await assert.rejects(readResume({ user, file: { size: 10 * 1024 * 1024 + 1, text: assert.fail } }), /10 MB/)
  await assert.rejects(readResume({ user, file: new Blob(['{']) }), /续写/)
  for (const id of [-1, 0, 1.2, '3', true, null, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(encodeResume({ user, id, songIds }))
    await assert.rejects(encodeResume({ user, id: 7, songIds: [id] }))
    await assert.rejects(inspectPlan({ api: assert.fail, id, songIds }))
  }
  for (const invalid of [[], [, 1], [1, 1]]) await assert.rejects(inspectPlan({ api: assert.fail, id: 7, songIds: invalid }))
})

test('实时核对只发目标编号，按原顺序保留缺失曲目，现有数仅计算交集', async () => {
  const signal = new AbortController().signal
  const input = songIds.slice()
  const result = await inspectPlan({
    signal, id: 7, songIds: input,
    async api(...args) {
      assert.deepEqual(args, ['inspect', { id: 7 }, signal])
      input.push(97)
      return { ...target, ids: [...target.ids, 8], extra: '不应转存' }
    },
  })
  assert.deepEqual(result, {
    target: { id: 7, name: '现有歌单', private: false, count: 4 },
    songIds, missing: [9, 2, 6], existing: 2,
  })
  assert.equal((await inspect({ ...target, private: null })).target.private, null)
  for (const bad of [{ id: 77 }, { ids: [null] }, { ids: null }, { name: ' ' }, { private: 1 }, { private: undefined }])
    await assert.rejects(inspect({ ...target, ...bad }), /核对/)
})

test('无缺失时绝不写入，非原计划的歌曲拒绝追加', async () => {
  const plan = await inspect({ ...target, ids: songIds })
  assert.deepEqual(await appendMissing({ plan, api: assert.fail }), { added: 0, skipped: 0 })
  await assert.rejects(appendMissing({
    plan: { ...plan, missing: [50], existing: 4 }, api: assert.fail,
  }), { written: 0, added: 0 })
})

test('每批最多 100 首，网络等待期间的变更不影响已确认计划，汇总后端新增与跳过首数', async () => {
  const plan = await inspect({ ...target, ids: [1] }, sequence(204))
  const signal = new AbortController().signal
  const batches = []
  const progress = []
  const result = await appendMissing({
    plan, signal, delay: 0,
    onProgress({ done, total, label }) {
      assert.ok(label)
      assert.equal(total, 203)
      progress.push(done)
    },
    async api(method, body, requestSignal) {
      assert.equal(method, 'append')
      assert.equal(requestSignal, signal)
      assert.deepEqual(body, { id: 7, ids: body.ids, confirm: true })
      plan.target.id = 90
      plan.missing.length = 0
      batches.push(body.ids)
      return { id: 7, added: body.ids.length - 1, skipped: 1 }
    },
  })
  assert.deepEqual(result, { added: 200, skipped: 3 })
  assert.deepEqual(batches.map(ids => ids.length), [100, 100, 3])
  assert.deepEqual(batches.flat(), sequence(204).slice(1))
  assert.deepEqual(progress, [0, 100, 200, 203])
})

test('后续批次中断只报告已核实的首数，保留状态码，不重发也不自动重试', async () => {
  const plan = await inspect({ ...target, ids: [] }, sequence(250))
  let calls = 0
  await assert.rejects(appendMissing({
    plan, delay: 0,
    async api() {
      if (++calls === 1) return { id: 7, added: 96, skipped: 4 }
      throw Object.assign(new Error('中断'), { status: 429 })
    },
  }), { status: 429, written: 100, added: 96 })
  assert.equal(calls, 2)
  for (const response of [
    null, { id: 7, added: 100 }, { id: 77, added: 100, skipped: 0 },
    { id: 7, added: 80, skipped: 19 }, { id: 7, added: -2, skipped: 102 },
    { id: 7, added: 1.5, skipped: 98.5 },
  ]) {
    await assert.rejects(appendMissing({ plan, api: async () => response, delay: 0 }),
      { status: 502, written: 0, added: 0 })
  }
})

test('取消会阻止下一批，已确认的写入仍进入进度', async () => {
  const plan = await inspect({ ...target, ids: [] }, sequence(205))
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(appendMissing({
    plan, signal: controller.signal,
    api: async () => {
      calls++
      return { id: 7, added: 91, skipped: 9 }
    },
    onProgress({ done }) { if (done) controller.abort() },
  }), { name: 'AbortError', written: 100, added: 91 })
  assert.equal(calls, 1)
  await assert.rejects(inspectPlan({ id: 7, songIds, signal: controller.signal, api: assert.fail }), { name: 'AbortError' })
})
