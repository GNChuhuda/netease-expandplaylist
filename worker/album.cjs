// Shared by the Worker and local studio. Keep only catalog labels used by
// album filters. Never copy descriptions, user data or full artist objects.
function label(value, max) {
  return typeof value === 'string'
    ? value.trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '')
    : ''
}

module.exports = function albumInfo(album) {
  const artists = Array.isArray(album?.artists) ? album.artists.slice(0, 20) : []
  return {
    name: label(album?.name, 256),
    type: label(album?.type, 40),
    subType: label(album?.subType, 40),
    artist: label(album?.artist?.name, 120),
    artists: artists.map(item => label(item?.name, 120)).filter(Boolean),
  }
}
