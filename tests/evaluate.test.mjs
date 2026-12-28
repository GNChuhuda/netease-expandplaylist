import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chooseSeeds } from '../web/recommend.mjs'
import { evaluateCase, splitAlbums } from '../web/evaluation.mjs'

const song = (id, albumId = id) => ({ id, albumId, artists: [{ id }] })
const originals = [song(1), song(2), song(3), song(4), song(5, 3)]
const similar = (seedId, ...songs) => ({ kind: 'similar', sourceId: seedId, seedId, songs })

test('同一专辑整组留出，去重、保持顺序且不修改原歌单', () => {
  const list = [...originals, song(1), song(6, null), song(7), song(8), song(9), song(10)]
  const { train, heldOut } = splitAlbums(list)
  assert.deepEqual(heldOut.map(s => s.id), [3, 5, 10])
  assert.deepEqual(train.map(s => s.id), [1, 2, 4, 7, 8, 9])
  assert.deepEqual(splitAlbums(list), { train, heldOut })
  assert.equal(list.length, 11)
  assert.throws(() => splitAlbums([song(1), song(2), song(3, 2)]), /至少需要 3 张/)
})

test('留出种子、自身歌单、无关来源和不可用歌曲均不能产生候选，空结果各率为零', () => {
  const evidence = [
    similar(3, song(5, 3)),
    { kind: 'related', seedId: 1, sourceId: 100, songs: originals },
    { ...similar(1, song(3)), sourceId: 3 },
    similar(1, song(2), song(7, 1), song(8)),
  ]
  const stats = evaluateCase({ originals, id: 100, evidence, unavailableIds: [8] })
  assert.equal(stats.candidateCount, 0)
  assert.equal(stats.candidateRecall, 0)
  for (const method of [stats.baseline, stats.model])
    assert.deepEqual(method, { count: 0, hits: 0, recall: 0, ndcg: 0, newArtistRate: 0, fillRate: 0 })
})

test('可见但未选中的原曲也不能作为种子参与评估', () => {
  const list = Array.from({ length: 25 }, (_, i) => song(i + 1))
  const { train, heldOut } = splitAlbums(list)
  const seeds = chooseSeeds(train)
  const extra = train.find(track => !seeds.includes(track))
  const stats = evaluateCase({ id: 900, originals: list, evidence: [similar(extra.id, ...heldOut)] })
  assert.equal(stats.coveredSeeds, 0)
  assert.equal(stats.candidateCount, 0)
})

test('按全部留出曲目计算 Recall 和 NDCG，候选可达与排入前 K 名分开计量', () => {
  const data = { id: 100, originals, evidence: [similar(1, song(6), song(3), song(3))] }
  const stats = evaluateCase(data, 4)
  assert.equal(stats.k, 4)
  assert.equal(stats.heldOutCount, 2)
  assert.equal(stats.reachableCount, 1)
  assert.equal(stats.candidateCount, 2)
  assert.equal(stats.candidateRecall, 0.5)
  assert.equal(stats.baseline.hits, 1)
  assert.equal(stats.baseline.recall, 0.5)
  assert.equal(stats.baseline.fillRate, 0.5)
  assert.equal(stats.baseline.newArtistRate, 1)
  assert.ok(Math.abs(stats.baseline.ndcg - 1 / (1 + Math.log2(3))) < 1e-10)
  assert.equal(evaluateCase(data, 1).baseline.recall, 0)
  assert.equal(evaluateCase(data, 1).candidateRecall, 0.5)
  assert.equal(evaluateCase(data, 4).model.recall, 0.5)
})

const script = fileURLToPath(new URL('../scripts/evaluate.mjs', import.meta.url))
function run(input) {
  const args = input ? [script, '-'] : [script]
  return spawnSync(process.execPath, args, { encoding: 'utf8', input })
}

test('虚构数据重复回放结果一致，快照与错误只显示汇总或通用提示', () => {
  const fixture = run()
  assert.equal(fixture.status, 0)
  assert.match(fixture.stdout, /虚构示例/)
  assert.equal(fixture.stdout, run().stdout)
  const sample = { version: 1, playlists: [{ id: 987654321, name: 'PRIVATE', originals,
    evidence: [similar(1, song(3))] }] }
  const local = run(JSON.stringify(sample))
  assert.equal(local.status, 0)
  assert.match(local.stdout, /候选可达率 50\.0%/)
  assert.doesNotMatch(local.stdout + local.stderr, /PRIVATE|987654321/)
  const broken = run('PRIVATE invalid json')
  assert.notEqual(broken.status, 0)
  assert.doesNotMatch(broken.stdout + broken.stderr, /PRIVATE|SyntaxError/)
})
