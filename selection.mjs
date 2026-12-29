// analyze() deduplicates IDs and puts the original songs first. Keep selection
// independent of the displayed page, search results and the cached analysis.
export function createSelection(result) {
  const positions = new Map(result.songs.map((s, i) => [Number(s.id), i]))
  const selected = new Set()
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
      const text = [song.name, song.artist, song.album]
        .join(' ')
        .normalize('NFKC')
        .toLowerCase()
      return terms.every((term) => text.includes(term))
    })
  }

  function selectedResult() {
    const songs = list('selected').map((song) => ({ ...song }))
    const originalCount = songs.filter(isOriginal).length
    const albums = new Map()
    const metadata = new Map(result.albums.map((a) => [Number(a.id), a]))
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
    selectedResult,
  }
}
