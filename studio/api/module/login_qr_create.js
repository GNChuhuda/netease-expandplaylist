const QRCode = require('qrcode')

module.exports = async ({ key }) => {
  const url = 'https://music.163.com/login?codekey=' + encodeURIComponent(key)
  const qrimg = await QRCode.toDataURL(url)
  return { status: 200, body: { code: 200, data: { qrimg } } }
}
