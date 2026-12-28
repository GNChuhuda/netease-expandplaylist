// A small adapter for the ten operations used by the playlist app. The client
// cannot choose an arbitrary upstream URL, protocol, proxy or module.
const request = require('./util/request')
const operations = {
  login_qr_key: require('./module/login_qr_key'),
  login_qr_create: require('./module/login_qr_create'),
  login_qr_check: require('./module/login_qr_check'),
  login_status: require('./module/login_status'),
  user_playlist: require('./module/user_playlist'),
  playlist_detail: require('./module/playlist_detail'),
  song_detail: require('./module/song_detail'),
  album: require('./module/album'),
  playlist_create: require('./module/playlist_create'),
  playlist_tracks: require('./module/playlist_tracks'),
}

for (const [name, operation] of Object.entries(operations)) {
  exports[name] = (query) => operation(query, request)
}
