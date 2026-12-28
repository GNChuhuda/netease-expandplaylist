import { icon } from './icons.mjs'

export const local =
  ['127.0.0.1', 'localhost'].includes(location.hostname) &&
  ['/', '/index.html'].includes(location.pathname)

// Pages never contacts an API, including localhost, or fetches remote cover art.
if (!local) {
  const policy = document.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "connect-src 'none'; img-src 'self' data:"
  document.head.append(policy)
}
export const $ = (id) => document.getElementById(id)
let accountId
export function setApiAccount(user) {
  accountId = user?.id
}
export const escape = (text) =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[
        ch
      ]),
  )

export function cover(value, size = 400) {
  if (Number.isInteger(value) && value >= 0 && value < 12) {
    const x = ((value % 4) * 100) / 3
    const y = Math.floor(value / 4) * 50
    return `<span class="art sample" style="background-position:${x}% ${y}%" aria-hidden="true"></span>`
  }
  const src =
    local && /^https:\/\//i.test(value)
      ? escape(value) +
        (value.includes('?') ? '&amp;' : '?') +
        'param=' +
        size +
        'y' +
        size
      : ''
  return `<span class="art" aria-hidden="true">${icon('disc')}${
    src ? `<img loading="lazy" src="${src}" alt="">` : ''
  }</span>`
}
document.addEventListener(
  'error',
  (e) => {
    if (e.target.matches?.('.art img')) e.target.remove()
  },
  true,
)

export async function api(method, data = {}, signal) {
  if (!local) throw new Error('请在本机版使用网易云账号')
  let response, value
  try {
    response = await fetch('/api/' + method, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accountId ? { 'X-Studio-User': String(accountId) } : {}),
      },
      body: JSON.stringify(data),
      signal,
    })
    value = await response.json()
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('无法连接本地服务，请确认启动窗口仍然打开。')
  }
  if (!response.ok) {
    const error = new Error(value.message || '请求未完成，请稍后重试。')
    error.status = response.status
    throw error
  }
  return value
}

const modal = $('modal')
let controller
let locked = false
export function closeDialog() {
  if (locked) return
  controller?.abort()
  modal.close()
  $('content').replaceChildren()
  $('actions').replaceChildren()
}
$('close').onclick = closeDialog
modal.addEventListener('cancel', (e) => {
  e.preventDefault()
  closeDialog()
})
modal.addEventListener('click', (e) => {
  if (e.target !== modal) return
  const r = modal.getBoundingClientRect()
  if (
    e.clientX < r.left ||
    e.clientX > r.right ||
    e.clientY < r.top ||
    e.clientY > r.bottom
  )
    closeDialog()
})
window.addEventListener('beforeunload', (e) => {
  if (locked) {
    e.preventDefault()
    e.returnValue = true
  }
})

export function dialog(
  title,
  body,
  buttons = [],
  { busy = false, wide = false } = {},
) {
  controller?.abort()
  controller = new AbortController()
  locked = busy
  modal.classList.toggle('wide', wide)
  $('close').hidden = busy
  $('modalTitle').textContent = title
  $('content').innerHTML = body
  $('actions').replaceChildren()
  for (const [label, action, style = 'secondary'] of buttons) {
    const button = document.createElement('button')
    button.className = style
    button.innerHTML = label
    button.onclick = action || closeDialog
    $('actions').append(button)
  }
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  $('content').scrollTop = 0
  return controller.signal
}

let toastTimer
export function toast(text) {
  clearTimeout(toastTimer)
  $('toast').textContent = text
  $('toast').hidden = false
  toastTimer = setTimeout(() => {
    $('toast').hidden = true
  }, 3300)
}

export function empty(message, type = 'disc', action = '', handler) {
  const box = document.createElement('div')
  box.className = 'empty'
  box.innerHTML = `${icon(type)}<p>${escape(message)}</p>`
  if (action) {
    const button = document.createElement('button')
    button.className = 'subtle'
    button.textContent = action
    button.onclick = handler
    box.append(button)
  }
  return box
}

export function playlistLink(id) {
  if (!/^\d+$/.test(id)) return ''
  return `<a class="link" href="https://music.163.com/#/playlist?id=${id}" target="_blank" rel="noopener noreferrer">查看歌单 ${icon(
    'external',
  )}</a>`
}

export function backupButtons() {
  return `<div class="backups"><button data-format="json">${icon(
    'download',
  )}JSON</button><button data-format="txt">${icon(
    'download',
  )}TXT</button></div>`
}

export function download(text, filename, type = 'application/json') {
  const file = new Blob([text], { type })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(file)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

export function bindBackup(element, record) {
  const { sourcePlaylistId, totalSongs, newPlaylistId, songIds, written } =
    record
  const result = { sourcePlaylistId, totalSongs, newPlaylistId, songIds }
  // A partial result contains every planned ID, plus the confirmed write count.
  if (written != null && written !== totalSongs) result.written = written
  element.querySelectorAll('[data-format]').forEach((button) => {
    button.onclick = () => {
      const format = button.dataset.format
      const text =
        format === 'json' ? JSON.stringify(result, null, 2) : songIds.join('\n')
      download(
        text,
        'expanded_playlist.' + format,
        format === 'json' ? 'application/json' : 'text/plain;charset=utf-8',
      )
    }
  })
}
