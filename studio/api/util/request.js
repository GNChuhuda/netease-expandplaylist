// Adapted from NeteaseCloudMusicApi 4.25.0 (MIT, see ../LICENSE).
// A fresh, process-local client identifier avoids importing any device list.
const { randomBytes } = require('node:crypto')
const encrypt = require('./crypto')
const deviceId = randomBytes(26).toString('hex')

function cookieString(values) {
  return Object.entries(values)
    .map(
      ([key, value]) =>
        encodeURIComponent(key) + '=' + encodeURIComponent(value),
    )
    .join('; ')
}

async function request(uri, data, { cookie = {}, crypto }) {
  const client = {
    os: 'iPhone OS',
    osver: '16.2',
    appver: '9.0.90',
    channel: 'distribution',
    deviceId,
    ...cookie,
  }
  const csrfToken = cookie.__csrf || ''
  let url, body, headers
  if (crypto === 'weapi') {
    url = 'https://music.163.com/weapi/' + uri.slice(5)
    body = encrypt.weapi({ ...data, csrf_token: csrfToken })
    headers = {
      Referer: 'https://music.163.com',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Cookie: cookieString(client),
    }
  } else {
    const header = {
      osver: client.osver,
      deviceId: client.deviceId,
      os: client.os,
      appver: client.appver,
      versioncode: client.versioncode || '140',
      mobilename: client.mobilename || '',
      buildver: client.buildver || String(Date.now()).slice(0, 10),
      resolution: client.resolution || '1920x1080',
      __csrf: csrfToken,
      channel: client.channel,
      requestId:
        Date.now() +
        '_' +
        String(Math.floor(Math.random() * 1000)).padStart(4, '0'),
    }
    if (cookie.MUSIC_U) header.MUSIC_U = cookie.MUSIC_U
    if (cookie.MUSIC_A) header.MUSIC_A = cookie.MUSIC_A
    url = 'https://interface.music.163.com/eapi/' + uri.slice(5)
    body = encrypt.eapi(uri, { ...data, header, e_r: false })
    headers = {
      'User-Agent': 'NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)',
      Cookie: cookieString(header),
    }
  }

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: new URLSearchParams(body),
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  })
  return {
    status: response.status,
    cookie: response.headers.getSetCookie(),
    body: await response.json(),
  }
}

module.exports = request
