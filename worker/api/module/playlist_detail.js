// 歌单详情

const createOption = require('../util/option.js')
module.exports = (query, request) => {
  const data = {
    id: query.id,
    n: 100000,
    s: 0,
  }
  return request(`/api/v6/playlist/detail`, data, createOption(query))
}
