import { readOriginals, throwIfAborted, wait } from './expand.mjs'

function idOf(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('歌单或歌曲编号无效，请重新读取。')
  return value
}

function playlistIds(sources) {
  if (!Array.isArray(sources) || sources.length < 2) throw new Error('请至少选择两张不同的歌单。')
  const ids = Array.from(sources, source => idOf(source?.id))
  if (new Set(ids).size !== ids.length) throw new Error('请勿重复选择同一张歌单。')
  return ids
}

// One read at a time, using only the selected IDs and the caller's session.
// Do not publish a partial set if a later source fails or the user cancels.
export async function readFusion({ sources, api, signal, onProgress = () => {}, delay = 300 }) {
  throwIfAborted(signal)
  playlistIds(sources)
  const selection = sources.slice()
  const lists = []
  let unavailableCount = 0
  for (const [sourceIndex, source] of selection.entries()) {
    if (sourceIndex) await wait(delay, signal)
    const data = await readOriginals({
      source, signal, delay, api,
      onProgress(progress) {
        const { done, total } = progress
        if (done && (!Number.isSafeInteger(total) || done > total))
          throw new Error('未能读取完整歌单，请刷新歌单后重试。')
        onProgress({ ...progress, sourceIndex, sourceCount: selection.length })
      },
    })
    throwIfAborted(signal)
    lists.push({ source, ...data })
    unavailableCount += data.unavailableCount
  }
  return { lists, unavailableCount }
}

// An unavailable track can still have a known ID. It counts for set
// membership, but cannot serve as a seed without a readable song record.
function indexLists(lists) {
  const sourceIds = playlistIds(Array.isArray(lists) && lists.map(list => list?.source))
  const songs = new Map()
  const membership = new Map()
  const unavailable = new Set()
  let unavailableCount = 0
  const queues = lists.map(({ originals, unavailableIds = [], unavailableCount: missing }, index) => {
    if (!Array.isArray(originals) || !originals.length || !Array.isArray(unavailableIds))
      throw new Error('歌单缺少可用的歌曲数据，请重新读取。')
    const count = missing ?? unavailableIds.length
    if (!Number.isSafeInteger(count) || count < unavailableIds.length)
      throw new Error('歌单的缺失曲目数量不一致，请重新读取。')
    unavailableCount += count
    const seen = new Set()
    for (const song of originals) {
      const id = idOf(song?.id)
      if (seen.has(id)) continue
      seen.add(id)
      if (!songs.has(id)) songs.set(id, { song, sources: [] })
      songs.get(id).sources.push(index)
    }
    const ids = [...seen]
    for (const value of unavailableIds) {
      const id = idOf(value)
      seen.add(id)
      unavailable.add(id)
    }
    for (const id of seen) membership.set(id, (membership.get(id) || 0) + 1)
    return { ids, incomplete: count > unavailableIds.length }
  })
  return { sourceIds, songs, queues, membership, unavailableCount, unavailableIds: [...unavailable] }
}

export function combineFusion(lists, operation, weights) {
  if (operation === 'mix' || operation === 'weighted')
    return fusionInputs(lists, operation, weights).originals
  if (!['union', 'intersection', 'difference'].includes(operation))
    throw new Error('请选择歌单融合方式。')
  const { songs, queues, membership } = indexLists(lists)
  if (operation === 'difference' && queues.slice(1).some(queue => queue.incomplete))
    throw new Error('后续歌单中有无法确认编号的歌曲，暂时无法计算差集。请重新读取或更换歌单。')
  const output = []
  for (const [id, { song, sources }] of songs) {
    if (operation === 'intersection' && membership.get(id) !== lists.length) continue
    if (operation === 'difference' && (sources[0] !== 0 || membership.get(id) !== 1)) continue
    output.push(song)
  }
  return output
}

// Merge streams by their next weighted midpoint. Equal weights yield strict
// round robin even as lists run out. Duplicates never consume another turn.
function interleave(queues, songs, weights) {
  const streams = queues.map(({ ids }, i) => ({ ids, weight: weights[i], served: 0, at: 0 }))
  const seen = new Set()
  const output = []
  while (seen.size < songs.size) {
    let next
    let earliest = Infinity
    for (const stream of streams) {
      while (seen.has(stream.ids[stream.at])) stream.at++
      if (stream.at === stream.ids.length) continue
      const turn = (stream.served + 0.5) / stream.weight
      if (!next || turn < earliest) {
        next = stream
        earliest = turn
      }
    }
    next.served++
    const id = next.ids[next.at++]
    seen.add(id)
    const { song, sources } = songs.get(id)
    output.push({ ...song, fusionSources: sources })
  }
  return output
}

export function fusionInputs(lists, operation, weights) {
  if (operation !== 'mix' && operation !== 'weighted') throw new Error('请选择混合推荐或加权推荐。')
  const { sourceIds, songs, queues, unavailableCount, unavailableIds } = indexLists(lists)
  const sourceWeights = operation === 'mix' ? sourceIds.map(() => 1) : weights
  if (!Array.isArray(sourceWeights) || sourceWeights.length !== queues.length ||
      queues.some((_, i) => !Number.isFinite(sourceWeights[i]) || sourceWeights[i] <= 0))
    throw new Error('请为每张歌单设置大于零的权重。')
  const total = sourceWeights.reduce((sum, weight) => sum + weight, 0)
  if (!Number.isFinite(total)) throw new Error('歌单权重过大，请重新设置。')
  // Every playlist gets its assigned mass regardless of its length. Shared
  // songs collect a contribution from each playlist. Sum of weights = |union|.
  const seedWeights = new Map()
  for (const [i, { ids }] of queues.entries()) {
    const share = sourceWeights[i] / total * songs.size / ids.length
    for (const id of ids) seedWeights.set(id, (seedWeights.get(id) || 0) + share)
  }
  const originals = interleave(queues, songs, sourceWeights)
  return { originals, unavailableCount, unavailableIds, sourceIds, seedWeights, sourceWeights: sourceWeights.slice() }
}
