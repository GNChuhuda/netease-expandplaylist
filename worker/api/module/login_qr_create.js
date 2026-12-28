const QRCode = require('qrcode/lib/core/qrcode')
const SVG = require('qrcode/lib/renderer/svg-tag')

module.exports = async ({ key }) => {
  const url = 'https://music.163.com/login?codekey=' + encodeURIComponent(key)
  const svg = SVG.render(QRCode.create(url), { margin: 4, width: 320 })
  const qrimg = 'data:image/svg+xml;base64,' + btoa(svg)
  return { status: 200, body: { code: 200, data: { qrimg } } }
}
