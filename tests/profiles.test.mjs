import test from 'node:test'
import assert from 'node:assert/strict'
import { PROFILES } from '../web/profiles.mjs'
import { chooseSeeds, rankRecommendations } from '../web/recommend.mjs'
import { collectEvidence, createDiscovery, discover } from '../web/discovery.mjs'

const song = (id, artist = id, extra = {}) => ({
  id, name: '歌' + id, artists: [{ id: artist, name: '艺人' + artist }], albumId: id, ...extra,
})
const similar = (seedId, ...songs) => ({ kind: 'similar', seedId, sourceId: seedId, songs })
const related = (seedId, sourceId, tag, ...songs) => ({
  kind: 'related', seedId, sourceId, styleTags: [tag], songs,
})
const originals = [song(1), song(2), song(3)]
const ids = rows => rows.map(row => row.id)
const rank = (profile, evidence, options = {}) => rankRecommendations({ originals, evidence, profile, ...options })
const local = { delay: 0, api: assert.fail }

test('六种模式保留综合默认值，熟悉歌手、新歌手和低热度按场景分别加权', () => {
  assert.deepEqual(Object.values(PROFILES).map(p => p.label),
    ['综合推荐', '精准推荐', '深度搜索', '沧海遗珠', '怀旧时光', '原声探索', '惊喜发现'])
  const evidence = [similar(1,
    song(4, 1, { popularity: 100 }), song(5, 1, { popularity: 0 }),
    song(6, 1, { popularity: 40 }), song(7, 7, { popularity: 23 }),
    song(8, 8, { releaseYear: 1980 }), song(9, 9, { album: '远航 游戏原声带' }))]
  assert.deepEqual(rank('default', evidence), rank(undefined, evidence))
  assert.deepEqual(rank('unsupported', evidence), rank('default', evidence))
  assert.equal(rank('default', evidence)[0].id, 4)
  assert.equal(rank('deep', evidence)[0].id, 7)
  assert.equal(rank('gems', evidence)[0].id, 6)
  assert.equal(rank('nostalgia', evidence)[0].id, 8)
  assert.equal(rank('ost', evidence)[0].id, 9)
  assert.equal(rank('gems', evidence, { onlyNewArtists: true }).some(s => !s.newArtist), false)
})

test('精准推荐看不同公开歌单的曲风交集，惊喜发现优先罕见的相关曲风并轮换', () => {
  const same = related(1, 100, '摇滚', song(4))
  const other = related(1, 101, '民谣', song(5))
  const evidence = [same, other, related(1, 102, '摇滚', song(6)), related(1, 103, '民谣', song(7))]
  evidence.push(related(1, 104, '摇滚', song(8)))
  assert.equal(rank('precise', evidence)[0].id, 4)
  assert.deepEqual(ids(rank('surprise', evidence)).slice(0, 2), [5, 4])
  assert.deepEqual(rank('surprise', evidence), rank('surprise', [...evidence, other, other]))
  const shared = [similar(1, song(9), song(10)), similar(2, song(10)), similar(3, song(10))]
  assert.equal(rank('precise', shared)[0].id, 10)
})

test('原声探索识别曲名与专辑名，未找到信号时仍提供合格作品', () => {
  for (const extra of [
    { album: '夜色 Original Motion Picture Soundtrack' },
    { album: 'アニメ オリジナルサウンドトラック' },
    { name: '白帆（动画片尾曲）' }, { album: '游戏原声音乐' },
  ]) {
    const evidence = [similar(1, song(4), song(5, 5, extra))]
    assert.deepEqual(ids(rank('ost', evidence)), [5, 4])
    assert.deepEqual(ids(rank('ost', evidence, { exclusions: { songIds: [5] } })), [4])
  }
})

test('任何来源标明伴奏即排除这个编号，保留同名原唱及用户主动加入的原曲', () => {
  const evidence = [
    similar(1, song(4, 6, { name: '晚风' }), song(5, 6, { name: '晚风' })),
    similar(2, song(4, 6, { name: '晚风（伴奏）' }), song(7, 7, { name: '云 - Karaoke' })),
  ]
  for (const profile of Object.keys(PROFILES)) {
    assert.deepEqual(ids(rank(profile, evidence)), [5])
    assert.deepEqual(ids(rank(profile, evidence.slice().reverse())), [5])
  }
  const state = createDiscovery({ originals: [song(1, 1, { name: '夏风 (Inst.)' })], evidence })
  state.includeOriginals = true
  assert.deepEqual(ids(state.selectedResult().songs), [1])
})

test('手动目标和账号排除优先于推荐模式，其他来源补充缺失资料', () => {
  const year = new Date().getUTCFullYear()
  const evidence = [
    similar(1, song(4, 4, { releaseYear: 1990, popularity: 98 }), song(5), song(6, 6, { releaseYear: year, popularity: 22 })),
    related(2, 50, '古典', song(5, 5, { releaseYear: year, popularity: 30 })),
  ]
  for (const profile of Object.keys(PROFILES)) {
    const result = rank(profile, evidence, {
      limit: 1, balanced: true, recentPercent: 100, lowPercent: 100,
      exclusions: { artistIds: [6] },
    })
    assert.deepEqual(ids(result), [5])
    assert.equal(result[0].releaseYear, year)
    assert.equal(result[0].popularity, 30)
  }
})

test('深度搜索扩大首批覆盖和公开歌单页，仍限流并跳过所有来源歌单', async () => {
  const seeds = Array.from({ length: 24 }, (_, i) => song(i + 1))
  const calls = []
  const result = await discover({
    originals: seeds, sourceIds: [100, 101], profile: 'deep', delay: 0,
    async api(method, body) {
      calls.push([method, body])
      if (method === 'similar') return { songs: [song(body.id + 50)] }
      if (method === 'related') return { playlists: [100, 101, 102, 103, 104, 105, 106].map(id => ({ id })) }
      return { songs: [] }
    },
  })
  assert.equal(result.seedCount, 16)
  assert.ok(calls.length <= 30)
  const pages = calls.filter(([m]) => m === 'tracks').map(([, body]) => body)
  assert.deepEqual(ids(pages), [102, 103, 104, 105, 106])
  assert.ok(pages.every(body => body.publicOnly && body.limit === 80))
  assert.equal(createDiscovery(result).profile, 'deep')
})

test('沧海遗珠多查原歌手作品，续查时不重复请求同一歌手', async () => {
  const seeds = Array.from({ length: 8 }, (_, i) => song(i + 1))
  const calls = []
  const options = {
    originals: seeds, profile: 'gems', delay: 0,
    async api(method, body) {
      if (method === 'related') return { playlists: [] }
      if (method === 'popular') calls.push(body.id)
      return { songs: [song(body.id + 100)] }
    },
  }
  const first = await collectEvidence(options)
  assert.equal(calls.length, 5)
  await collectEvidence({ ...options, continuation: first.continuation })
  assert.deepEqual(new Set(calls), new Set(ids(seeds)))
  assert.equal(calls.length, 8)
})

test('改模式仅重做预备批，保留已看批次、已选及各批当时的模式', async () => {
  const evidence = [similar(1, song(4), song(5), song(6, 6, { releaseYear: 1999 }), song(7, 7, { album: '配乐 OST' }))]
  const state = createDiscovery({ originals, evidence }, { preferences: { limit: 1 } })
  state.toggle(state.batch[0], true)
  await state.prefetch(local)
  state.queueSettings({ profile: 'ost' })
  assert.equal(state.preparedCount, null)
  await state.prefetch(local)
  assert.equal(state.profile, 'default')
  assert.deepEqual(ids(state.batch), [4])
  await state.nextBatch(local)
  assert.equal(state.profile, 'ost')
  assert.deepEqual(ids(state.batch), [7])
  state.queueSettings({ profile: 'nostalgia' })
  await state.nextBatch(local)
  assert.equal(state.profile, 'nostalgia')
  assert.deepEqual(ids(state.batch), [6])
  assert.ok(state.goToBatch(1))
  assert.equal(state.profile, 'default')
  assert.deepEqual(ids(state.selectedResult().songs), [4])
  assert.ok((await state.nextBatch(local)).cached)
  assert.equal(state.profile, 'ost')
})

test('两张规模悬殊的来源按相对份额选择代表曲和多批推荐，共享曲目不重复', async () => {
  const seeds = Array.from({ length: 100 }, (_, i) => song(i + 1, i + 1, { fusionSources: [i < 6 ? 0 : 1] }))
  const options = {
    sourceWeights: [30, 70],
    seedWeights: new Map(seeds.map(s => [s.id, s.id <= 6 ? 5 : 70 / 94])),
  }
  assert.equal(chooseSeeds(seeds, 10, options).filter(s => s.id <= 6).length, 3)
  const evidence = seeds.map(s => similar(s.id, ...[1, 2, 3].map(i => song(100 + s.id * 3 + i))))
  const state = createDiscovery({ originals: seeds, evidence, ...options }, { preferences: { limit: 10 } })
  const seen = new Set()
  for (let i = 0; i < 3; i++) {
    if (i) await state.nextBatch(local)
    assert.equal(state.batch.filter(s => s.seedId <= 6).length, 3)
    state.batch.forEach(s => seen.add(s.id))
  }
  assert.equal(seen.size, 30)
  seeds[0].fusionSources = [0, 1]
  assert.equal(new Set(ids(chooseSeeds(seeds, 10, options))).size, 10)
})

test('小于一首歌的来源份额可跨批累积，来源不足时仍用合格歌曲补满', async () => {
  const seeds = originals.slice(0, 2).map((s, i) => ({ ...s, fusionSources: [i] }))
  const evidence = [similar(1, song(50)), similar(2, ...Array.from({ length: 60 }, (_, i) => song(100 + i)))]
  const state = createDiscovery({ originals: seeds, evidence, sourceWeights: [1, 99] }, { preferences: { limit: 10 } })
  const results = []
  for (let i = 0; i < 6; i++) {
    if (i) await state.nextBatch(local)
    results.push(...ids(state.batch))
  }
  assert.ok(results.indexOf(50) >= 49)
  assert.equal(new Set(results).size, 60)
})
