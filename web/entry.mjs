// Static Pages cannot configure frame-ancestors through a meta element.
// Keep the controls hidden and never request a QR code in an embedded page.
const notice = document.getElementById('loadNotice')
if (window.self !== window.top) {
  notice.textContent = '请在浏览器中单独打开拾音，再扫码登录。'
} else {
  import('./studio.mjs')
    .then(() => {
      document.querySelector('header.top').hidden = false
      document.querySelector('main').hidden = false
      notice.remove()
    })
    .catch(() => {
      notice.textContent = '拾音未能正常加载，请刷新页面重试。'
    })
}
