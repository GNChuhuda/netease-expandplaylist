// A small adapter for the operations used by the playlist app. The client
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
  simi_song: require('./module/simi_song'),
  simi_playlist: require('./module/simi_playlist'),
  artist_top_song: require('./module/artist_top_song'),
  record_recent_song: require('./module/record_recent_song'),
  user_record: require('./module/user_record'),
  likelist: require('./module/likelist'),
  album_sublist: require('./module/album_sublist'),
  playlist_create: require('./module/playlist_create'),
  playlist_tracks: require('./module/playlist_tracks'),
}

for (const [name, operation] of Object.entries(operations)) {
  exports[name] = (query) => operation(query, request)
}
