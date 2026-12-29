import { throwIfAborted } from './expand.mjs'

const filters = new Map([
  ['heard', { scope: 'listening', field: 'songIds' }],
  ['artists', { scope: 'listening', field: 'artistIds' }],
  ['likes', { scope: 'likes', field: 'songIds' }],
  ['albums', { scope: 'albums', field: 'albumIds' }],
])

function readScope(scope, response) {
  const invalid = new Error('筛选数据不完整，未启用此项。')
  if (typeof response?.partial !== 'boolean') throw invalid
  const data = { partial: response.partial }
  for (const field of ['songIds', 'artistIds', 'albumIds']) {
    const ids = response[field]
    if (!Array.isArray(ids) || !ids.every(id => Number.isSafeInteger(id) && id > 0)) throw invalid
    // Retain only fields for this scope, never the full API response.
    for (const filter of filters.values()) {
      if (filter.scope === scope && filter.field === field) data[field] = new Set(ids)
    }
  }
  return data
}

// Per playlist, in memory only. Consumers receive independent snapshots.
export function createFilterState() {
  const enabled = new Set()
  const records = new Map()
  const pending = new Map()

  function clear() {
    for (const request of pending.values()) request.cancel()
    pending.clear()
    records.clear()
    enabled.clear()
  }

  async function change(key, on, { api, signal } = {}) {
    if (!filters.has(key) || typeof on !== 'boolean') throw new Error('无效的筛选选项。')
    const { scope } = filters.get(key)
    if (!on) {
      const request = pending.get(scope)
      if (request?.key === key) request.cancel()
      enabled.delete(key)
      if (![...enabled].some(k => filters.get(k).scope === scope)) records.delete(scope)
      return
    }
    throwIfAborted(signal)
    if (records.has(scope)) {
      enabled.add(key)
      return
    }
    if (pending.has(scope)) throw new Error('正在读取筛选数据，请稍候。')

    const controller = new AbortController()
    let stopped
    let rejectRead
    const cancelled = new Promise((_, reject) => { rejectRead = reject })
    // Reject promptly even when a transport ignores the abort signal.
    function stop(error) {
      if (stopped) return
      stopped = error
      pending.delete(scope)
      rejectRead(error)
      controller.abort()
    }
    const cancel = () => stop(new DOMException('已取消读取筛选数据', 'AbortError'))
    pending.set(scope, { key, cancel })
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => stop(new Error('读取筛选数据超时，请稍后重试。')), 35000)
    try {
      const result = await Promise.race([cancelled, api('exclusions', { scope }, controller.signal)])
      if (stopped) throw stopped
      records.set(scope, readScope(scope, result))
      enabled.add(key)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (pending.get(scope)?.cancel === cancel) pending.delete(scope)
    }
  }

  function coverage(key) {
    if (!enabled.has(key)) return null
    const { scope, field } = filters.get(key)
    const data = records.get(scope)
    return { count: data[field].size, partial: data.partial }
  }

  function exclusions() {
    const result = {
      songIds: new Set(), artistIds: new Set(), albumIds: new Set(),
      requireArtist: enabled.has('artists'), requireAlbum: enabled.has('albums'),
    }
    for (const key of enabled) {
      const { scope, field } = filters.get(key)
      const record = records.get(scope)
      for (const id of record[field]) result[field].add(id)
      // A listening record may identify the song but omit some or all credits.
      if (key === 'artists') {
        result.listeningIds = new Set(record.songIds)
        for (const id of record.songIds) result.songIds.add(id)
      }
    }
    return result
  }

  return { change, active: key => enabled.has(key), coverage, exclusions, clear }
}
