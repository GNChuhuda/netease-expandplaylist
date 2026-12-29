import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, isBackingTrack } from '../web/expand.mjs'

test('recognizes explicit backing versions, not orchestral music or lyrics in titles', () => {
  for (const name of ['天晴伴奏', '海（伴奏）', '月 [Inst.]', '夜 - instrumental ver.', '風-Off Vocal-', 'Y (Karaoke)',
    '光 (Original Instrumental)', '花 (カラオケ)', '花伴奏版', '海 【原版伴奏】', '海(伴奏带和声)',
    '夕阳（降调伴奏）','Rain (Backing Track)', 'Wind (OFF VOCAL Ver.)', '海 伴奏'])
    assert.equal(isBackingTrack({ name }), true, name)
  for (const name of ['我的伴奏是雨', '我为你伴奏', '夜 (钢琴版)', '纯音乐', 'Interstellar (Original Soundtrack)',
    'Instrumentals', 'Instinct', 'Instrumental Love', '歌（无伴奏合唱）', '冬 (Live)', '爱 (Acoustic)', undefined])
    assert.equal(isBackingTrack({ name, album: '伴奏', artist: 'Karaoke' }), false, name)
})

test('album expansion and cached recomputation skip new backing songs but retain the originals', async () => {
  const originals = [{ id: 1, name: '海 (伴奏)', albumId: 11 }, { id: 2, name: '蓝', albumId: 22 }]
  let calls = 0
  const options = { source: { id: 1, count: 2 }, delay: 0, albumCache: new Map(),
    async api(method, { id }) {
      ++calls
      if (method === 'tracks') return { songs: originals }
      return { album: { name: id === 11 ? '雨 OST' : '蓝' }, songs: [
        { id: 1, name: '海 (伴奏)' }, { id: 3, name: '蓝 (Inst.)' }, { id: 4, name: '夜 伴奏' },
        { id, name: '序曲' },
      ] }
    } }
  const regular = await analyze(options)
  assert.deepEqual(regular.songs.map(s => s.id), [1, 2, 22])
  const ost = await analyze({ ...options, albumTypes: ['ost'] })
  assert.deepEqual(ost.songs.map(s => s.id), [1, 2, 11, 22])
  assert.equal(ost.skippedBackingCount, 2)
  assert.equal(ost.addedCount, 2)
  assert.equal(calls, 3)
})
