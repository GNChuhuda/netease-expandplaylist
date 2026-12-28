import { icon } from './icons.mjs'
import { API_ORIGIN } from './endpoint.mjs'

export const $ = (id) => document.getElementById(id)
// The only permitted API endpoint is set at release time. Reject URL paths,
// ports, credentials, query strings and non-Worker hosts before any request.
const workerHost = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/
const methods = new Set(['qr', 'check', 'session', 'logout', 'playlists', 'tracks', 'album', 'create', 'add'])
// Only the encrypted envelope is returned by the Worker. Keep it and the
// matching random tab identifier in this module, never in browser storage.
let accountId
let tab = crypto.randomUUID()
let envelope = ''
let sequence = 0
let applied = 0
export function setApiAccount(user) {
  if (!user) {
    tab = crypto.randomUUID()
    envelope = ''
  }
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
  let src = ''
  let url
  if (typeof value === 'string' && value) {
    try {
      url = new URL(value)
    } catch {
      // Invalid artwork falls back to the local disc icon.
    }
  }
  if (
    url?.protocol === 'https:' &&
    url.hostname.endsWith('.music.126.net') &&
    !url.username &&
    !url.password &&
    !url.port
  ) {
    url.search = '?param=' + size + 'y' + size
    url.hash = ''
    src = escape(url.href)
  }
  return `<span class="art" aria-hidden="true">${icon('disc')}${
    src
      ? `<img loading="lazy" src="${src}" referrerpolicy="no-referrer" alt="">`
      : ''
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
  if (window.self !== window.top || !methods.has(method))
    throw new Error('请在浏览器中单独打开拾音。')
  if (typeof API_ORIGIN !== 'string' || !workerHost.test(API_ORIGIN))
    throw new Error('扫码服务尚未配置，可以先使用离线版。')
  const requestTab = tab
  const requestId = ++sequence
  const session = envelope
  if (method === 'logout') {
    envelope = ''
    applied = requestId
  }
  let response, value
  try {
    response = await fetch(API_ORIGIN + '/api/' + method, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      mode: 'cors',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      keepalive: method === 'logout',
      headers: {
        'Content-Type': 'application/json',
        'X-Studio-Tab': requestTab,
        ...(session ? { 'X-Studio-Session': session } : {}),
        ...(accountId ? { 'X-Studio-User': String(accountId) } : {}),
      },
      body: JSON.stringify(data),
      signal: signal || AbortSignal.timeout(method === 'logout' ? 8000 : 35000),
    })
    value = (response.headers.get('content-type') || '').includes(
      'application/json',
    )
      ? await response.json()
      : null
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('无法连接拾音，请检查网络后重试。')
  }
  signal?.throwIfAborted()
  if (method !== 'logout' && (requestTab !== tab || requestId < applied))
    throw new DOMException('会话已结束', 'AbortError')
  const incoming = response.headers.get('X-Studio-Session')
  if (method !== 'logout' && requestTab === tab) {
    if (incoming === 'clear' || [401, 409].includes(response.status)) {
      envelope = ''
      applied = requestId
    } else if (response.ok && value) {
      if (incoming) {
        envelope = incoming
        applied = requestId
      } else if (method === 'qr' || method === 'create' ||
        (method === 'check' && value.code === 803)) {
        throw new Error(method === 'create'
          ? '未能确认写入会话，请先在网易云音乐中检查新歌单，避免重复创建。'
          : '无法建立登录会话，请刷新二维码重试。')
      }
    }
  }
  if (!response.ok || !value) {
    const error = new Error(value?.message || '请求未完成，请刷新页面后重试。')
    error.status = response.status
    throw error
  }
  if (accountId && method !== 'logout')
    document.dispatchEvent(new Event('session-request'))
  return value
}

const modal = $('modal')
let controller
let locked = false
export function closeDialog() {
  if (locked) return
  discardDialog()
}
export function discardDialog() {
  locked = false
  controller?.abort()
  modal.close()
  $('modalTitle').textContent = ''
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
