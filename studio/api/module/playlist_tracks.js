const createOption = require('../util/option')

// Only append the requested batch once. Never retry a write automatically.
module.exports = (query, request) =>
  request(
    '/api/playlist/manipulate/tracks',
    {
      op: 'add',
      pid: query.pid,
      trackIds: JSON.stringify(query.tracks.split(',')),
      imme: 'true',
    },
    createOption(query),
  )
