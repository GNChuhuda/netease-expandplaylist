import { icon } from './icons.mjs'
import {
  $,
  escape,
  api,
  probeConnection,
  setApiAccount,
  cover,
  closeDialog,
  discardDialog,
  dialog,
  toast,
  empty,
  playlistLink,
  backupButtons,
  bindBackup,
} from './ui.mjs'
import { preview } from './preview.mjs'
import { openPicker } from './picker.mjs'
import { ALBUM_TYPES } from './expand.mjs'
import { createFusionView } from './fusion-view.mjs'

document
  .querySelectorAll('[data-icon]')
  .forEach((el) => (el.outerHTML = icon(el.dataset.icon)))

let user = null
let records = []
let idleTimer
let deadline = 0
let playlists = []
let selected, request, previewCache
let filter = 'all'
let loading = true
let loadError = ''
let pendingLogin
let connectionCheck
let firstVisit = true
let sessionEnd = 0
let mode = 'full'
let pickerRequest
let chosen = false
const fusion = createFusionView(item => {
  const oldName = $('name').value
  const keep = oldName && oldName !== suggestedName(selected)
  select(item)
  if (item && keep) {
    $('name').value = oldName
    countName()
  }
  for (const button of $('playlists').querySelectorAll('[data-index]'))
    button.setAttribute('aria-pressed', fusion.has({ id: Number(button.dataset.id) }))
})
function recommending() {
  return mode === 'discover' || (mode === 'fusion' && fusion.recommends)
}

const albumTypes = $('albumTypes')
$('albumChoices').innerHTML = Object.entries(ALBUM_TYPES).map(([key, name]) =>
  `<label><input type="checkbox" name="albumTypes" value="${key}" autocomplete="off">${escape(name)}</label>`,
).join('')
function enabledAlbums() {
  return [...albumTypes.querySelectorAll('input')].filter(input => input.checked).map(input => input.value)
}
albumTypes.onchange = () => {
  if (!previewCache || mode === 'discover') return
  // Retain the read-only catalog, never the old set of publishable tracks.
  previewCache.albumTypes = enabledAlbums()
  delete previewCache.result
  if (previewCache.selection) {
    previewCache.previousPicks = previewCache.selection.list('selected')
    delete previewCache.selection
  }
  if (mode === 'custom' && !$('picker').hidden) showPicker(false)
}

function page() {
  const history = !!user && location.hash === '#history'
  $('historyPage').hidden = !history
  $('expandPage').hidden = !user || history
  $('welcome').hidden = !!user
  $('navigation').hidden = !user
  $('sessionBadge').hidden = !!user
  for (const link of [$('homeNav'), $('historyNav')]) {
    if (link.id === (history ? 'historyNav' : 'homeNav'))
      link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  if (history) {
    if (recommending() && !$('picker').hidden) showLibrary()
    showHistory()
  }
  window.scrollTo(0, 0)
}
window.addEventListener('hashchange', page)

function resetSearch() {
  filter = 'all'
  $('search').value = ''
  renderPlaylists()
}
function renderPlaylists() {
  const list = $('playlists')
  const query = $('search').value.trim().toLowerCase()
  for (const button of $('filters').children) {
    button.setAttribute('aria-pressed', button.dataset.filter === filter)
  }
  if (loading) {
    list.replaceChildren(empty('正在读取歌单…', 'refresh'))
    return
  }
  if (loadError) {
    list.replaceChildren(empty(loadError, 'alert', '重新加载', loadLibrary))
    return
  }
  const matches = playlists.filter(
    (p) =>
      (filter === 'all' || p.owned === (filter === 'owned')) &&
      p.name.toLowerCase().includes(query),
  )
  if (!matches.length) {
    list.replaceChildren(
      playlists.length
        ? empty('没有符合条件的歌单', 'search', '查看全部歌单', resetSearch)
        : empty('这个账号还没有歌单', 'disc', '重新加载', loadLibrary),
    )
    return
  }
  list.innerHTML = matches
    .map(
      (p, index) => `
    <button class="playlist" data-index="${index}" data-id="${Number(p.id)}" aria-pressed="${
        mode === 'fusion' ? fusion.has(p) : selected?.id === p.id
      }">
      <span class="cover">${cover(p.cover)}<span class="tick">${icon(
        'check',
      )}</span></span>
      <span class="caption"><strong title="${escape(p.name)}">${escape(
        p.name,
      )}</strong>
        <span class="muted">${p.private ? icon('lock') : ''}${escape(
        p.count,
      )} 首</span>
      </span>
    </button>`,
    )
    .join('')
  list.onclick = (e) => {
    const button = e.target.closest('[data-index]')
    if (!button) return
    const item = matches[button.dataset.index]
    if (mode === 'fusion') return fusion.toggle(item)
    chosen = true
    if (selected?.id !== item.id) select(item)
    list
      .querySelector('[aria-pressed="true"]')
      ?.setAttribute('aria-pressed', 'false')
    button.setAttribute('aria-pressed', 'true')
    if (mode !== 'full') showPicker()
  }
}
function countName() {
  const name = $('name')
  $('count').textContent = name.value.length + '/40'
  name.setCustomValidity(name.value.trim() ? '' : '请填写新歌单名称')
}
function suggestedName(item) {
  if (!item) return ''
  if (item.fusion) return item.name
  const suffix = mode === 'discover' ? ' · 新发现' : mode === 'custom' ? ' · 自选版' : ' · 扩展版'
  return item.name.slice(0, 40 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
}
function select(item) {
  selected = item
  // Editing the name or privacy shouldn't require another full set of album reads.
  previewCache = { albumTypes: enabledAlbums(), albumCache: new Map() }
  $('selected').innerHTML = item
    ? `
    <div class="mini">${cover(item.cover, 160)}</div>
    <div class="caption"><strong title="${escape(item.name)}">${escape(
        item.name,
      )}</strong>
    <span class="muted">${escape(item.count)} 首歌曲${item.fusion ? '（去重前）' : ''}</span></div>`
    : mode === 'fusion' ? '<span class="muted">请选择至少两张歌单</span>' : '<span class="muted">请选择一个歌单</span>'
  $('name').disabled = !item
  $('name').value = suggestedName(item)
  countName()
  updatePreview()
}

function activeSelection() {
  return recommending() ? previewCache?.discovery : previewCache?.selection
}
function updatePreview() {
  if (mode === 'fusion' && $('picker').hidden) {
    $('preview').disabled = loading || !selected?.fusion
    $('previewLabel').textContent = fusion.recommends ? '设置推荐偏好' : '预览融合结果'
    $('toSettings').hidden = !selected
    $('mobileLabel').textContent = '已选 ' + fusion.size + ' 张 · ' + $('previewLabel').textContent
    $('pickSummary').hidden = true
    $('pickSummary').textContent = ''
    return
  }
  const custom = mode !== 'full'
  const selection = activeSelection()
  const count = selection?.size || 0
  const picking = custom && !$('picker').hidden
  $('preview').disabled = loading || !selected?.count ||
    (custom && (!picking || !count || !!selection?.filtering || !!selection?.loading))
  $('previewLabel').textContent = recommending() ? '预览推荐歌单' : custom ? '预览已选歌曲' : '预览扩展结果'
  $('toSettings').hidden = !selected || (custom && (!picking || !count))
  $('mobileLabel').textContent = custom ? '已选 ' + count + ' 首 · 扩展设置' : '扩展设置'
  $('pickSummary').hidden = !custom
  $('pickSummary').textContent = !custom ? '' : !picking
    ? mode === 'discover' ? '请选择一张歌单作为推荐依据。' : '请选择要扩展的歌单。'
    : recommending() && !selection ? '先设置筛选条件，开始推荐后再挑选歌曲。'
    : !count ? '请勾选想加入新歌单的歌曲。'
    : recommending() ? '已选 ' + count + ' 首推荐' +
      (selection.includeOriginals ? '，另保留 ' + selection.data.originals.length + ' 首原曲' : '，不含原曲')
    : '将加入新歌单 · ' + count + ' 首'
}
function showLibrary(scroll = false) {
  pickerRequest?.abort()
  pickerRequest = null
  albumTypes.disabled = false
  $('picker').replaceChildren()
  $('picker').hidden = true
  $('library').hidden = false
  $('fusionControls').hidden = mode !== 'fusion'
  updatePreview()
  if (scroll) $('modeBar').scrollIntoView({ block: 'start' })
}
function showPicker(scroll = true) {
  if (!selected || loading || !user) return
  pickerRequest?.abort()
  pickerRequest = new AbortController()
  $('library').hidden = true
  $('fusionControls').hidden = true
  $('picker').hidden = false
  updatePreview()
  $('picker').setAttribute('aria-label', recommending() ? '智能推荐' : '自选歌曲')
  const options = {
    source: selected,
    cache: previewCache,
    expired,
    signal: pickerRequest.signal,
    change: () => showLibrary(true),
    changed: updatePreview,
  }
  if (recommending()) {
    // Don't make QR sign-in wait for the recommendation and evaluation code.
    $('picker').textContent = '正在打开智能推荐…'
    import('./discover-view.mjs')
      .then(({ openDiscovery }) => {
        if (!options.signal.aborted) return openDiscovery(options)
      })
      .catch(() => {
        if (!options.signal.aborted) $('picker').replaceChildren(
          empty('智能推荐未能加载，请稍后重试。', 'alert', '返回歌单', options.change))
      })
  } else {
    const input = document.activeElement?.closest('#albumChoices input')
    albumTypes.disabled = true
    openPicker(options).finally(() => {
      if (options.signal.aborted) return
      albumTypes.disabled = false
      if (input && document.activeElement === document.body) input.focus({ preventScroll: true })
    })
  }
  if (scroll) $('modeBar').scrollIntoView({ block: 'start' })
}
function switchMode(next) {
  if (mode === 'fusion' || next === 'fusion') {
    fusion.reset()
    chosen = false
    select(null)
  }
  const rename = $('name').value === suggestedName(selected)
  mode = next
  albumTypes.hidden = mode === 'discover' || mode === 'fusion'
  for (const button of $('modes').children)
    button.setAttribute('aria-pressed', button.dataset.mode === mode)
  $('modeHint').textContent = mode === 'fusion'
    ? '选两张或更多歌单。确认后只建新歌单，原歌单保持不变。'
    : mode === 'discover'
    ? '选好歌单和筛选条件，再点「开始智能推荐」。默认跳过原专辑。'
    : mode === 'custom'
    ? '选歌单后自动展开。调整扩展类型时，仍在列表中的歌会保留勾选。'
    : '保留原曲，按下方设置补全专辑并去重。'
  if (rename) {
    $('name').value = suggestedName(selected)
    countName()
  }
  showLibrary()
  if (mode === 'fusion') {
    fusion.render()
    renderPlaylists()
    return
  }
  if (mode !== 'full' && chosen && selected) showPicker()
  else if (mode !== 'full' && !chosen) {
    select(null)
    renderPlaylists()
  } else if (mode === 'full' && !selected && playlists.length) {
    select(playlists.find((p) => p.count) || playlists[0])
    renderPlaylists()
  }
}
$('modes').onclick = (event) => {
  const next = event.target.closest('button')?.dataset.mode
  if (next && next !== mode) switchMode(next)
}

$('search').oninput = renderPlaylists
$('name').oninput = countName
$('filters').onclick = (e) => {
  if (!e.target.dataset.filter) return
  filter = e.target.dataset.filter
  renderPlaylists()
}
for (const layout of ['list', 'grid']) {
  $(layout).onclick = () => {
    $('playlists').classList.toggle('list', layout === 'list')
    $('grid').setAttribute('aria-pressed', layout === 'grid')
    $('list').setAttribute('aria-pressed', layout === 'list')
  }
}
$('toSettings').onclick = () =>
  $('settings').scrollIntoView({ behavior: 'smooth', block: 'center' })
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => {
    $('toSettings').classList.toggle('hide', entry.isIntersecting)
  }).observe($('settings'))
}

async function loadLibrary() {
  if (!user) return
  request?.abort()
  const controller = new AbortController()
  request = controller
  loadError = ''
  loading = true
  chosen = false
  if (mode === 'fusion') fusion.reset()
  showLibrary()
  $('refresh').disabled = true
  renderPlaylists()
  try {
    const response = await api('playlists', {}, controller.signal)
    if (controller.signal.aborted) return
    playlists = response.playlists
  } catch (error) {
    if (controller.signal.aborted) return
    if (error.status === 401 || error.status === 409) return expired(error)
    loadError = error.message
    playlists = []
  }
  loading = false
  $('refresh').disabled = false
  if (mode === 'fusion') fusion.render()
  select(mode !== 'full' ? null :
    playlists.find((p) => p.id === selected?.id) ||
      playlists.find((p) => p.count) ||
      playlists[0],
  )
  resetSearch()
}

function setAccount(account) {
  request?.abort()
  discardDialog()
  clearTimeout(idleTimer)
  records = []
  playlists = []
  $('playlists').onclick = null
  $('playlists').replaceChildren()
  $('records').replaceChildren()
  $('search').value = ''
  $('toast').hidden = true
  user = account
  setApiAccount(user)
  $('profile').hidden = !user
  $('refresh').hidden = !user
  $('profile').innerHTML = user
    ? `${cover(user.avatar, 80)}<span>${escape(user.name)}</span>${icon(
        'down',
      )}`
    : ''
  $('settingsForm').reset()
  for (const input of albumTypes.querySelectorAll('input')) input.checked = false
  chosen = false
  select(null)
  switchMode('full')
  if (user) {
    sessionEnd = Date.now() + 2 * 60 * 60 * 1000
    restartIdleTimer()
    loadLibrary()
  } else {
    resetQr('请刷新二维码，重新扫码登录', 'qr')
  }
  if (location.hash === '#history') history.replaceState(null, '', '#expand')
  page()
}

function expired(error, writing = false) {
  setAccount(null)
  const reason =
    error.status === 409
      ? '登录会话已切换，请在新标签页继续操作。'
      : '登录已失效，请重新扫码。'
  if (writing) {
    dialog(
      '写入中断',
      `<p>${reason}请先在网易云音乐中检查新歌单，避免重复创建。</p>`,
      [['知道了']],
    )
  } else toast(reason)
}

// Only actual API activity extends the idle deadline. A hidden tab's timers
// may be throttled, so also check the deadline when it becomes visible.
function restartIdleTimer() {
  clearTimeout(idleTimer)
  deadline = Math.min(sessionEnd, Date.now() + 15 * 60 * 1000)
  idleTimer = setTimeout(checkExpiry, deadline - Date.now())
}
function checkExpiry() {
  if (user && Date.now() >= deadline) logout('会话已超时，请重新扫码。')
}
document.addEventListener('session-request', restartIdleTimer)
document.addEventListener('visibilitychange', checkExpiry)
window.addEventListener('focus', checkExpiry)
window.addEventListener('pagehide', () => {
  firstVisit = false
  if (user) logout()
  else {
    discardDialog()
    if (pendingLogin) api('logout').catch(() => {})
    resetQr('请刷新二维码，重新扫码登录', 'qr')
  }
})

async function logout(message) {
  if (!user) return
  // Start the request with this session's tab identifier. Immediately discard
  // all page data even if disconnected or navigating away.
  const end = api('logout')
  setAccount(null)
  $('login').disabled = true
  try {
    await end
    if (message) toast(message)
  } catch {
    toast('已清除本页数据。未确认云端退出，请在网易云检查登录设备。')
  } finally {
    $('login').disabled = false
  }
}

function clearConnectionCheck() {
  connectionCheck?.abort()
  connectionCheck = null
  if (!$('connectionTest')) return
  $('connectionTest').hidden = true
  $('connectionResult').hidden = true
  $('connectionResult').textContent = ''
}

async function diagnose(allowRetry = false) {
  if (user || pendingLogin || connectionCheck || !$('connectionTest')) return
  const check = new AbortController()
  connectionCheck = check
  const result = $('connectionResult')
  const button = $('connectionTest')
  result.hidden = button.hidden = false
  button.disabled = true
  result.textContent = '正在检测扫码服务连接…'
  const timer = setTimeout(() => check.abort(), 6000)
  const status = await probeConnection(check.signal)
  clearTimeout(timer)
  if (connectionCheck !== check) return
  connectionCheck = null
  button.disabled = false
  // Retry only the initial, undisplayed QR. Never repeat a login confirmation
  // or a playlist operation, and never replace a code already shown to a user.
  if (status === 'ok' && allowRetry && !document.hidden) return login(false)
  const messages = {
    ok: '扫码服务已连通。请稍后刷新二维码。如果仍失败，可能是取码或登录确认暂时遇到问题。',
    service: '已连到扫码服务，但服务响应异常。请稍后再试。',
    limited: '请求过于频繁。请等一分钟后再刷新二维码。',
    config: '请从拾音的 GitHub Pages 正式网址打开页面，并检查是否允许连接扫码服务。',
    network: '当前网络未能连接扫码服务（workers.dev）。可切换到手机热点，再点「检测连接」。',
  }
  result.textContent = status === 'network' && navigator.onLine === false
    ? '浏览器显示当前已离线。请恢复网络，再点「检测连接」。'
    : messages[status]
}
if ($('connectionTest')) $('connectionTest').onclick = () => diagnose()

function resetQr(message, symbol = 'alert') {
  clearConnectionCheck()
  pendingLogin?.abort()
  pendingLogin = null
  if (message && !user) setApiAccount(null)
  $('qrImage').innerHTML = icon(symbol)
  $('qrState').textContent = message
  $('login').disabled = false
}

async function login(allowRetry = true) {
  if (user || document.hidden) return
  clearConnectionCheck()
  firstVisit = false
  // A previous QR response can arrive late. Start with a fresh tab identifier.
  if (pendingLogin) api('logout').catch(() => {})
  pendingLogin?.abort()
  setApiAccount(null)
  const flow = new AbortController()
  pendingLogin = flow
  const { signal } = flow
  $('login').disabled = true
  $('qrState').textContent = allowRetry ? '正在获取二维码…' : '已连通扫码服务，正在重新获取二维码…'
  $('qrImage').innerHTML = '<span class="spinner"></span>'
  let displayed = false
  function connectionFailed() {
    resetQr(displayed ? '未能确认扫码状态，请先检查手机上的登录结果' : '获取二维码超时或连接中断')
    diagnose(allowRetry && !displayed)
  }
  async function requestQr(method) {
    const timer = setTimeout(() => {
      if (!signal.aborted) connectionFailed()
    }, 20000)
    try {
      return await api(method, {}, signal)
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    const { image } = await requestQr('qr')
    if (signal.aborted) return
    if (!/^data:image\/(png|svg\+xml)[;,]/.test(image))
      return resetQr('二维码加载失败，请刷新')
    const img = new Image()
    img.alt = '网易云音乐登录二维码'
    img.onerror = () => {
      if (!signal.aborted) resetQr('无法显示二维码，请刷新')
    }
    img.src = image
    $('qrImage').replaceChildren(img)
    displayed = true
    $('qrState').textContent = '请扫码登录'
    $('login').disabled = false
    while (!signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 2500))
      if (signal.aborted) return
      if (document.hidden) continue
      const status = await requestQr('check')
      if (signal.aborted) return
      if (status.code === 800) return resetQr('二维码已过期，请刷新')
      if (status.code === 802) {
        $('qrImage').innerHTML = icon('check')
        $('qrState').textContent = '扫码成功，请在手机上确认'
      }
      if (status.code === 803 && status.user) {
        resetQr('', 'qr')
        setAccount(status.user)
        toast('已登录网易云音乐')
        return
      }
    }
  } catch (error) {
    if (signal.aborted) return
    if (error.kind === 'network') return connectionFailed()
    resetQr(error.message || '登录失败，请刷新二维码重试')
  }
}
$('refresh').onclick = loadLibrary
$('login').onclick = () => login()
$('profile').onclick = () =>
  dialog(
    '当前账号',
    `<p>已登录网易云音乐账号 <b>${escape(
      user.name,
    )}</b>。退出拾音会清空当前页面的歌单和扩展记录，已创建的歌单会保留在网易云音乐中。</p>
    <p class="muted">如需撤销网易云端的登录，请在网易云音乐 App 中检查登录设备。</p>`,
    [['取消'], ['退出登录', () => logout('已退出拾音'), 'primary']],
  )

$('settingsForm').onsubmit = (event) => {
  event.preventDefault()
  if (!user || !selected?.count || loading || $('preview').disabled) return
  if (mode === 'fusion' && fusion.recommends && $('picker').hidden) return showPicker()
  const custom = mode === 'custom' || recommending()
  const selection = activeSelection()
  if (custom && (!selection?.size || $('picker').hidden)) return
  preview({
    source: selected,
    name: $('name').value.trim(),
    privacy: Number(new FormData(event.target).get('privacy')),
    expired,
    save: saveRecord,
    custom,
    recommended: recommending(),
    cache: custom ? { result: selection.selectedResult() } : previewCache,
  })
}

$('help').onclick = () => $('userGuide').showModal()

function saveRecord(record) {
  records = [record, ...records].slice(0, 20)
  if (record.newPlaylistId) {
    playlists.unshift({
      id: record.newPlaylistId,
      name: record.name,
      cover: selected.cover,
      count: record.written,
      owned: true,
      private: record.privacy === 10,
    })
    renderPlaylists()
  }
  if (!$('historyPage').hidden) showHistory()
}
function showHistory() {
  const list = $('records')
  $('clear').hidden = true
  if (!records.length) {
    list.replaceChildren(
      empty('还没有扩展记录', 'history', '去选择歌单', () => {
        location.hash = '#expand'
      }),
    )
    return
  }
  $('clear').hidden = false
  list.innerHTML =
    '<p class="muted">仅显示本次会话中最近 20 条记录。退出、刷新或关闭页面后清空。</p>'
  for (const record of records) {
    const row = document.createElement('article')
    row.className = 'history-item'
    row.innerHTML = `${cover(
      record.cover,
      160,
    )}<div class="caption"><strong>${escape(record.name)}</strong>
    <span class="muted">${new Date(record.time).toLocaleString('zh-CN', {
      hour12: false,
    })} · ${
      record.written === record.totalSongs
        ? '已添加 ' + record.totalSongs + ' 首'
        : '部分写入 ' +
          record.written +
          '/' +
          record.totalSongs +
          ' 首，下载包含全部计划曲目'
    }</span></div>
    ${backupButtons()}${playlistLink(record.newPlaylistId)}`
    bindBackup(row, record)
    list.append(row)
  }
}
$('clear').onclick = () =>
  dialog(
    '清空扩展记录',
    '<p>清空本次会话的扩展记录？网易云音乐里的歌单和已下载的备份会保留。</p>',
    [
      ['取消'],
      [
        '清空',
        () => {
          records = []
          closeDialog()
          showHistory()
        },
        'primary',
      ],
    ],
  )

page()
function startWhenVisible() {
  if (firstVisit && !document.hidden) login()
}
document.addEventListener('visibilitychange', startWhenVisible)
startWhenVisible()
