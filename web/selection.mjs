// analyze() deduplicates IDs and puts the original songs first. Keep selection
// independent of the displayed page, search results and the cached analysis.
export function createSelection(result, selectedIds = []) {
  const positions = new Map(result.songs.map((s, i) => [Number(s.id), i]))
  const metadata = new Map(result.albums.map((a) => [Number(a.id), a]))
  // Drafts can only check songs present in this fresh, filtered analysis.
  const selected = new Set(selectedIds.filter(id => positions.has(id)))
  const has = (song) => selected.has(Number(song.id))
  const isOriginal = (song) =>
    positions.get(Number(song.id)) < result.originalCount

  function toggle(song, checked = !has(song)) {
    const id = Number(song.id)
    if (!positions.has(id)) return
    if (checked) selected.add(id)
    else selected.delete(id)
  }

  function setMany(songs, checked) {
    for (const song of songs) toggle(song, checked)
  }

  function list(filter = 'all', query = '') {
    const terms = query.trim().normalize('NFKC').toLowerCase().split(/\s+/)
    return result.songs.filter((song) => {
      if (filter === 'original' && !isOriginal(song)) return false
      if (filter === 'added' && isOriginal(song)) return false
      if (filter === 'selected' && !has(song)) return false
      if (!terms[0]) return true
      const album = metadata.get(Number(song.albumId))
      const text = [song.name, song.artist, song.album, album?.name, album?.albumArtist]
        .join(' ')
        .normalize('NFKC')
        .toLowerCase()
      return terms.every((term) => text.includes(term))
    })
  }

  // Group the eligible songs once. Hidden matches must never be changed by
  // an album checkbox when a filter or search term narrows the list.
  let groups
  function albumGroups(matches = result.songs) {
    if (!groups) {
      const byAlbum = new Map()
      for (const song of result.songs) {
        const id = Number(song.albumId)
        const known = Number.isSafeInteger(id) && id > 0
        const key = known ? 'album:' + id : 'track:' + song.id
        if (!byAlbum.has(key)) {
          const info = known ? metadata.get(id) : undefined
          byAlbum.set(key, {
            key, known, songs: [], originalCount: 0,
            name: known ? info?.name || song.album || '未命名专辑' : song.name || '未命名歌曲',
            artist: info?.albumArtist || info?.artist || song.artist || '未知歌手',
            cover: info?.cover || song.cover,
          })
        }
        const group = byAlbum.get(key)
        group.songs.push(song)
        if (isOriginal(song)) group.originalCount++
      }
      groups = [...byAlbum.values()]
    }
    const visible = new Set(matches.map(song => Number(song.id)))
    const rows = []
    for (const group of groups) {
      const shown = group.songs.filter(song => visible.has(Number(song.id)))
      if (shown.length) rows.push({ ...group, shown })
    }
    return rows
  }

  function selectedResult() {
    const songs = list('selected').map((song) => ({ ...song }))
    const originalCount = songs.filter(isOriginal).length
    const albums = new Map()
    for (const song of songs) {
      const id = Number(song.albumId)
      if (!Number.isSafeInteger(id) || id <= 0 || albums.has(id)) continue
      const album = metadata.get(id)
      albums.set(
        id,
        album
          ? { ...album }
          : { id, name: song.album, cover: song.cover, artist: song.artist },
      )
    }
    return {
      songs,
      albums: [...albums.values()],
      originalCount,
      addedCount: songs.length - originalCount,
      missingCount: 0,
      unavailableCount: 0,
      unavailableAlbums: 0,
      ...(result.skippedBackingCount ? { skippedBackingCount: result.skippedBackingCount } : {}),
      ...(result.skippedAlbums?.length ? {
        skippedAlbums: result.skippedAlbums.map(album => ({ ...album, types: [...album.types] })),
      } : {}),
    }
  }

  return {
    get size() {
      return selected.size
    },
    has,
    isOriginal,
    toggle,
    setMany,
    list,
    albumGroups,
    selectedResult,
  }
}
