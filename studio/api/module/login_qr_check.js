const createOption = require('../util/option')

module.exports = (query, request) =>
  request(
    '/api/login/qrcode/client/login',
    { key: query.key, type: 3 },
    createOption(query),
  )
