import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, ALBUM_TYPES, classifyAlbum } from '../web/expand.mjs'

test('综艺按节目名和期数判别，原声带优先于群星，现场优先于群星', () => {
  for (const [category, samples] of Object.entries({
    variety: [
      { name: '乐队的夏天2 第5期', subType: '现场版' },
      { name: '歌手2025 第3期', artist: '歌手2026', subType: '现场版' },
      { name: '我们的综艺 现场版' }, { name: '青春 第十一期' },
      { artists: ['声生不息'], subType: '现场版' },
    ],
    ost: [
      { name: '墨色 电影原声带', artist: '群星' },
      { name: 'The Boat That Rocked (Movie Soundtrack)', artist: 'Various Artists', subType: '录音室版' },
      { name: '海港 O.S.T.' }, { type: '原声带' }, { name: '光 電視劇原聲帶' },
      { name: '霜の夜 オリジナルサウンドトラック' }, { name: 'Album ＯＳＴ Part.1' },
    ],
    live: [
      { name: '《我爱你》- 低苦艾大乐队现场纪念特辑', subType: '录音室版' },
      { name: '回到夏天 演唱会', artist: '群星' }, { name: 'In the City (Live)' },
      { subType: '现场版' }, { name: 'LIVE AT THE GARDEN' }, { name: '山海 現場版' },
    ],
    various: [
      { type: '精选集', artist: '群星' }, { artists: ['Various Artists'] }, { artist: 'V.A.' },
    ],
  })) {
    for (const sample of samples) assert.deepEqual(classifyAlbum(sample), [category], JSON.stringify(sample))
  }
})

test('普通专辑、单人合集、合作曲和包含相似字母的标题不默认排除', () => {
  for (const item of [
    {}, { name: '群星闪耀时', artist: '盘尼西林' }, { name: '旋律合集', type: '合集', artist: 'ELYX' },
    { name: 'Alive' }, { name: 'Live Forever' }, { name: 'Lost in Time' }, { name: 'ROST PAGE GENE' },
    { type: 'EP', artists: ['甲', '乙', '丙'] }, { type: '精选集', name: '歌手的生活' },
  ]) assert.deepEqual(classifyAlbum(item), [])
})

test('所有 16 种多选组合只影响新增，按歌单复用成功的专辑查询，保持原曲顺序', async () => {
  const albums = [
    { name: '沙洲 电影原声带', artist: '群星' },
    { name: '春雨', subType: '现场版' },
    { name: '合辑', artists: ['群星'] },
    { name: '歌手2025 第3期', subType: '现场版' },
    { name: '雨夜', type: '专辑', subType: '录音室版' },
  ]
  const originals = albums.map((a, i) => ({ id: i + 1, albumId: i + 1, album: '简名' }))
  originals.push({ id: 10, albumId: 1 }, { id: 11, albumId: null })
  const source = { id: 1, count: originals.length }
  const albumCache = new Map()
  const keys = ['ost', 'live', 'various', 'variety']
  assert.deepEqual(Object.keys(ALBUM_TYPES), keys)
  let calls = 0
  const api = async (method, { id }) => {
    calls++
    if (method === 'tracks') return { songs: originals }
    assert.equal(method, 'album')
    return { album: albums[id - 1], songs: [originals[id - 1], { id: id + 100 }] }
  }
  for (let mask = 0; mask < 16; mask++) {
    const albumTypes = keys.filter((_, i) => mask & (1 << i))
    const result = await analyze({ api, source, albumCache, albumTypes, delay: 0 })
    assert.deepEqual(result.songs.slice(0, originals.length), originals)
    assert.deepEqual(result.songs.slice(originals.length).map(s => s.id),
      [...albumTypes.map(key => keys.indexOf(key) + 101), 105])
    assert.deepEqual(result.skippedAlbums.flatMap(s => s.types), keys.filter(k => !albumTypes.includes(k)))
    assert.equal(result.unavailableAlbums, 0)
    assert.equal(result.albums[0].name, albums[0].name)
    assert.equal(calls, 6)
  }
  await analyze({ api, source: { ...source, id: 2 }, albumCache, delay: 0 })
  assert.equal(calls, 12)
})

test('专辑暂时不可用不缓存，不能将错误当作类型过滤，歌手不是专辑署名', async () => {
  const source = { id: 1, count: 1 }
  let attempt = 0
  const api = async method => {
    if (method === 'tracks') return { songs: [{ id: 1, albumId: 3, artist: '群星' }] }
    if (++attempt === 1) throw Object.assign(new Error(), { status: 404 })
    return { songs: [{ id: 2 }] }
  }
  const options = { api, source, albumCache: new Map(), delay: 0 }
  const initial = await analyze(options)
  assert.equal(initial.unavailableAlbums, 1)
  assert.deepEqual(initial.skippedAlbums, [])
  const retry = await analyze(options)
  assert.equal(retry.addedCount, 1)
  assert.equal(retry.unavailableAlbums, 0)
})
