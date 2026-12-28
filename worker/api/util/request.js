// Adapted from NeteaseCloudMusicApi 4.25.0 (MIT, see ../LICENSE).
const encrypt = require('./crypto')

// The caller supplies an isolated upstream cookie jar for each session.
// Neither browser headers nor unrelated cookies are forwarded to NetEase.
function upstreamCookies(cookie) {
  const result = {}
  for (const name of ['deviceId', 'MUSIC_U', 'MUSIC_A', '__csrf']) {
    if (typeof cookie[name] === 'string' && cookie[name]) {
      result[name] = cookie[name]
    }
  }
  return result
}

function setCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie()
  if (typeof headers.getAll === 'function') return headers.getAll('Set-Cookie')
  return []
}

function cookieString(values) {
  return Object.entries(values)
    .map(
      ([key, value]) =>
        encodeURIComponent(key) + '=' + encodeURIComponent(value),
    )
    .join('; ')
}

async function request(uri, data, { cookie = {}, crypto: protocol }) {
  const client = {
    os: 'iPhone OS',
    osver: '16.2',
    appver: '9.0.90',
    channel: 'distribution',
    ...upstreamCookies(cookie),
  }
  const csrfToken = client.__csrf || ''
  let url, body, headers
  if (protocol === 'weapi') {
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
      versioncode: '140',
      buildver: String(Date.now()).slice(0, 10),
      __csrf: csrfToken,
      channel: client.channel,
      requestId:
        Date.now() +
        '_' +
        String(
          globalThis.crypto.getRandomValues(new Uint16Array(1))[0] % 1000,
        ).padStart(4, '0'),
    }
    if (!client.deviceId) delete header.deviceId
    if (client.MUSIC_U) header.MUSIC_U = client.MUSIC_U
    if (client.MUSIC_A) header.MUSIC_A = client.MUSIC_A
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
  // A rate-limiting response can be HTML. Preserve its status instead of
  // reporting a JSON parse failure as a network error.
  if (response.status === 429 || response.status === 509)
    return { status: response.status, cookie: [], body: { code: 429 } }
  return {
    status: response.status,
    cookie: setCookies(response.headers),
    body: await response.json(),
  }
}

module.exports = request
