import { icon } from './icons.mjs'
import { API_ORIGIN, BACKUP_ORIGIN } from './endpoint.mjs'
import { throwIfAborted } from './expand.mjs'

export const $ = (id) => document.getElementById(id)
// The two endpoints are pinned by the release. No URL, file or browser
// storage value can redirect a login or a playlist operation.
const workerHost = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/
const methods = new Set(['qr', 'check', 'session', 'logout', 'playlists', 'tracks', 'album', 'create', 'add',
  'similar', 'related', 'popular', 'exclusions', 'inspect', 'append'])
export const hasBackup = BACKUP_ORIGIN === 'https://shiyin-connect.pages.dev' &&
  API_ORIGIN === 'https://shiyin-playlist.netease-expandplaylist.workers.dev'
let endpoint = API_ORIGIN

export function newTabId() {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = crypto.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
        hex.slice(16, 20), hex.slice(20)].join('-')
    }
  }
  throw new Error('浏览器不支持安全随机数，请使用新版浏览器打开此页。')
}

// Keep the session envelope and matching tab identifier in memory only.
// The separate draft key returned on login is never sent back with requests.
let accountId
let tab
let envelope = ''
let sequence = 0
let applied = 0
let lastLogout = 0
export function setApiAccount(user) {
  if (!user) {
    endpoint = API_ORIGIN
    tab = undefined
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

// Probe only the Worker. Never send, read back into or renew the current
// login session, even if this finishes after the user has retried.
async function probe(origin, signal) {
  if (window.self !== window.top || !workerHost.test(API_ORIGIN)) return 'config'
  try {
    const response = await fetch(origin + '/api/session', {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Tab': newTabId() },
      body: '{}',
      signal,
    })
    if (response.status === 429) return 'limited'
    if (response.status === 403) return 'config'
    if (!response.ok) return 'service'
    return (await response.json())?.user === null ? 'ok' : 'service'
  } catch {
    return 'network'
  }
}

// Race anonymous, read-only probes, never QR requests or authenticated
// calls. A late losing response has no access to the active envelope.
async function reachable(signal, avoid) {
  throwIfAborted(signal)
  const lines = [API_ORIGIN, BACKUP_ORIGIN].filter(line => line !== avoid)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, 6500)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.any(lines.map(async origin => {
      const status = await probe(origin, controller.signal)
      if (status !== 'ok') throw status
      return { status, origin }
    }))
  } catch (error) {
    return {status: error.errors?.find(reason => reason !== 'network') || 'network'}
  } finally {
    clearTimeout(timer)
    cancel()
    signal?.removeEventListener('abort', cancel)
  }
}
export async function probeConnection(signal) {
  if (!hasBackup) return probe(API_ORIGIN, signal)
  return (await reachable(signal)).status
}
export function currentLine() { return endpoint }
export async function pickLoginLine(signal, avoid) {
  if (!hasBackup) return 'ok'
  const selected = await reachable(signal, avoid)
  throwIfAborted(signal)
  if (tab || envelope || accountId) throw new Error('请在新的登录流程中选择线路。')
  if (selected.origin) endpoint = selected.origin
  return selected.status
}

export async function api(method, data = {}, signal) {
  return request(method, data, signal, false)
}

// Public catalog lookups may overlap a foreground operation like playlist
// creation. Their response must never replace its session or reset idle time.
export async function prefetchSimilar(method, data, signal) {
  if (method !== 'similar') throw new Error('后台只能预查相似歌曲。')
  return request(method, data, signal, true)
}

// Only catalog routes whose Worker lookups omit the user's NetEase cookie.
// In particular, do not allow a regular (possibly private) playlist read.
export async function prefetchCatalog(method, data, signal) {
  if (method === 'similar') return prefetchSimilar(method, data, signal)
  if (method === 'related' || method === 'popular' || (method === 'tracks' && data?.publicOnly === true))
    return request(method, data, signal, true)
  throw new Error('只能在后台查询公开的推荐来源。')
}

async function request(method, data, signal, background) {
  throwIfAborted(signal)
  if (window.self !== window.top || !methods.has(method))
    throw new Error('请在浏览器中单独打开拾音。')
  if (typeof API_ORIGIN !== 'string' || !workerHost.test(API_ORIGIN))
    throw new Error('扫码服务尚未配置，可以先使用离线版。')
  // Allocate on first request so missing secure randomness can be reported
  // in the login panel instead of aborting module evaluation.
  if (!tab) tab = newTabId()
  const requestTab = tab
  const requestUser = accountId
  const requestId = ++sequence
  const session = envelope
  if (method === 'logout') {
    envelope = ''
    applied = requestId
    lastLogout = requestId
  }
  let response, value, timer
  let requestSignal = signal
  if (!requestSignal) {
    const timeout = method === 'logout' ? 8000 : 35000
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      requestSignal = AbortSignal.timeout(timeout)
    } else {
      const controller = new AbortController()
      requestSignal = controller.signal
      timer = setTimeout(() => controller.abort(), timeout)
    }
  }
  try {
    response = await fetch(endpoint + '/api/' + method, {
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
      signal: requestSignal,
    })
    value = (response.headers.get('content-type') || '').includes(
      'application/json',
    )
      ? await response.json()
      : null
  } catch (error) {
    if (signal?.aborted) throw error
    const failure = new Error('无法连接拾音，请检查网络后重试。')
    if (!response || requestSignal.aborted) failure.kind = 'network'
    throw failure
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  throwIfAborted(requestSignal)
  if (method !== 'logout' && (requestTab !== tab || requestUser !== accountId ||
    requestId < lastLogout || (!background && requestId < applied)))
    throw new DOMException('会话已结束', 'AbortError')
  const incoming = response.headers.get('X-Studio-Session')
  if (!background && method !== 'logout' && requestTab === tab) {
    if (incoming === 'clear' || [401, 409].includes(response.status)) {
      envelope = ''
      applied = requestId
    } else if (response.ok && value) {
      if (incoming) {
        envelope = incoming
        applied = requestId
      } else if (method === 'qr' || method === 'create' || method === 'inspect' ||
        (method === 'check' && value.code === 803)) {
        if (method === 'inspect') throw new Error('无法核实目标歌单会话，请重新核对。')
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
  if (!background && accountId && method !== 'logout')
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
  if (record.sourcePlaylistIds) result.sourcePlaylistIds = record.sourcePlaylistIds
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
