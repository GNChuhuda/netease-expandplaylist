import { icon } from './icons.mjs'
import { ALBUM_TYPES } from './expand.mjs'
import { samples } from './demo.mjs'
import { configurePages, openLocal } from './pages.mjs'
import {
  $,
  escape,
  api,
  local,
  setApiAccount,
  cover,
  closeDialog,
  dialog,
  toast,
  empty,
  playlistLink,
  backupButtons,
  bindBackup,
} from './ui.mjs'
import { preview } from './preview.mjs'

document
  .querySelectorAll('[data-icon]')
  .forEach((el) => (el.outerHTML = icon(el.dataset.icon)))

$('albumChoices').innerHTML = Object.entries(ALBUM_TYPES).map(([key, label]) =>
  `<label><input type="checkbox" autocomplete="off" name="albumTypes" value="${key}" />${escape(label)}</label>`,
).join('')

let user = null
let library = null
let playlists = []
let selected, request, previewCache
let filter = 'all'
let loading = true
let loadError = ''

function page() {
  const history = local && location.hash === '#history'
  $('historyPage').hidden = !history
  $('expandPage').hidden = history
  for (const link of [$('homeNav'), $('historyNav')]) {
    if (link.id === (history ? 'historyNav' : 'homeNav'))
      link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  if (history) showHistory()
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
    <button class="playlist" data-index="${index}" aria-pressed="${
        selected?.id === p.id
      }">
      <span class="cover">${cover(p.cover)}<span class="tick">${icon(
        'check',
      )}</span></span>
      <span class="caption"><strong title="${escape(p.name)}">${escape(
        p.name,
      )}</strong>
        <span class="muted">${p.private ? icon('lock') : ''}${p.count} 首</span>
      </span>
    </button>`,
    )
    .join('')
  list.onclick = (e) => {
    const button = e.target.closest('[data-index]')
    if (!button || button.getAttribute('aria-pressed') === 'true') return
    select(matches[button.dataset.index])
    list
      .querySelector('[aria-pressed="true"]')
      ?.setAttribute('aria-pressed', 'false')
    button.setAttribute('aria-pressed', 'true')
  }
}
function countName() {
  const name = $('name')
  $('count').textContent = name.value.length + '/40'
  name.setCustomValidity(name.value.trim() ? '' : '请填写新歌单名称')
}
function select(item) {
  selected = item
  // Keep reads reusable only while this account, library and playlist stay selected.
  previewCache = { albumCache: new Map() }
  $('selected').innerHTML = item
    ? `
    <div class="mini">${cover(item.cover, 160)}</div>
    <div class="caption"><strong title="${escape(item.name)}">${escape(
        item.name,
      )}</strong>
    <span class="muted">${item.count} 首歌曲</span></div>`
    : '<span class="muted">请选择一个歌单</span>'
  const suffix = ' · 扩展版'
  $('name').disabled = !item
  $('name').value = item
    ? item.name.slice(0, 40 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') +
      suffix
    : ''
  countName()
  $('preview').disabled = !item?.count
  $('toSettings').hidden = !item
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
new IntersectionObserver(([entry]) => {
  $('toSettings').classList.toggle('hide', entry.isIntersecting)
}).observe($('settings'))

async function loadLibrary() {
  request?.abort()
  const controller = new AbortController()
  request = controller
  loadError = ''
  if (!user) {
    playlists = library?.playlists || samples
  } else {
    loading = true
    $('refresh').disabled = true
    renderPlaylists()
    try {
      const response = await api('playlists', {}, controller.signal)
      if (controller.signal.aborted) return
      playlists = response.playlists
    } catch (error) {
      if (controller.signal.aborted) return
      if (error.status === 401) return expired()
      loadError = error.message
      playlists = []
    }
  }
  loading = false
  $('refresh').disabled = false
  select(
    playlists.find((p) => p.id === selected?.id) ||
      playlists.find((p) => p.count) ||
      playlists[0],
  )
  resetSearch()
}

function setAccount(account) {
  user = account
  setApiAccount(user)
  $('login').hidden = !!user
  $('profile').hidden = !user
  $('demo').hidden = !!user
  $('refresh').hidden = !user
  $('profile').innerHTML = user
    ? `${cover(user.avatar, 80)}<span>${escape(user.name)}</span>${icon(
        'down',
      )}`
    : ''
  $('settingsForm').reset()
  select(null)
  loadLibrary()
  page()
}
function expired() {
  setAccount(null)
  toast('登录已失效，请重新扫码')
}

async function login() {
  if (!local) return openLocal()
  const signal = dialog(
    '扫码登录网易云音乐',
    `
    <div class="qr"><div class="qr-image" id="qrImage"><span class="spinner"></span></div>
    <strong id="qrState" role="status">正在获取二维码…</strong>
    <p class="muted">在网易云音乐 App 中打开「扫一扫」</p>
    <button id="renew" class="subtle">${icon(
      'refresh',
    )} 刷新二维码</button></div>`,
  )
  $('renew').onclick = login
  function failed(message) {
    $('qrState').textContent = message
    $('qrImage').innerHTML = icon('alert')
  }
  try {
    const { image } = await api('qr', {}, signal)
    if (signal.aborted) return
    const img = new Image()
    img.alt = '网易云音乐登录二维码'
    img.src = image
    $('qrImage').replaceChildren(img)
    $('qrState').textContent = '请扫码登录'
    while (!signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 2200))
      if (signal.aborted) return
      const status = await api('check', {}, signal)
      if (signal.aborted) return
      if (status.code === 800) return failed('二维码已过期，请刷新')
      if (status.code === 802)
        $('qrState').textContent = '扫码成功，请在手机上确认'
      if (status.code === 803 && status.user) {
        closeDialog()
        location.hash = '#expand'
        setAccount(status.user)
        toast('已登录网易云音乐')
        return
      }
    }
  } catch (error) {
    if (!signal.aborted) failed(error.message)
  }
}
$('refresh').onclick = loadLibrary
$('login').onclick = login
$('profile').onclick = () =>
  dialog(
    '当前账号',
    `<p>已登录网易云音乐账号 <b>${escape(
      user.name,
    )}</b>。退出后将返回示例模式，浏览器内的扩展记录会保留。</p>`,
    [
      ['取消'],
      [
        '退出登录',
        async () => {
          try {
            await api('logout')
            closeDialog()
            setAccount(null)
          } catch (error) {
            dialog('退出失败', `<p>${escape(error.message)}</p>`, [['关闭']])
          }
        },
        'primary',
      ],
    ],
  )

$('settingsForm').onsubmit = (event) => {
  event.preventDefault()
  if (!selected?.count || loading) return
  const form = new FormData(event.target)
  preview({
    source: selected,
    name: $('name').value.trim(),
    privacy: Number(form.get('privacy')),
    albumTypes: form.getAll('albumTypes'),
    demo: !user,
    library,
    format: form.get('format'),
    login,
    expired,
    save: saveRecord,
    cache: previewCache,
  })
}

$('help').onclick = () =>
  dialog(
    '使用帮助',
    `
  <div class="tips">
    <h3>1　登录并选择歌单</h3>
    <p>点击「扫码登录」，用网易云音乐 App 扫码并确认。登录后可以选择自己创建或收藏的歌单。未登录时只能预览示例数据。</p>
    <h3>2　选择专辑类型并预览</h3>
    <p>填写新歌单名称并选择可见范围。默认补全普通专辑，想补全原声带、现场、群星或综艺专辑，可在「额外扩展」中勾选。预览保留能读取的原曲，按歌曲 ID 去重，可随时取消分析。</p>
    <h3>3　确认创建</h3>
    <p>确认后才会在网易云音乐新建歌单，分批加入歌曲。请保持页面和启动窗口开启。完成后可以下载歌曲 ID 清单。</p>
    <p>登录凭证由本机服务临时保管。最近 20 次扩展记录按账号保存在此浏览器，可在「扩展记录」中清空。</p>
  </div>`,
    [['知道了', null, 'primary']],
  )

function storageKey() {
  return 'shiyin.history.' + user.id
}
function historyItems() {
  try {
    const records = JSON.parse(localStorage.getItem(storageKey()) || '[]')
    return records.filter(
      (item) =>
        item &&
        Array.isArray(item.songIds) &&
        Number.isInteger(item.totalSongs) &&
        Number.isInteger(item.written),
    )
  } catch {
    return []
  }
}
function saveRecord(record) {
  const records = [record, ...historyItems()].slice(0, 20)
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
  try {
    localStorage.setItem(storageKey(), JSON.stringify(records))
  } catch {
    return false
  } finally {
    if (!$('historyPage').hidden) showHistory()
  }
  return true
}
function showHistory() {
  const list = $('records')
  $('clear').hidden = true
  if (!user) {
    list.replaceChildren(
      empty('登录后查看这个浏览器里的扩展记录', 'history', '扫码登录', login),
    )
    return
  }
  const items = historyItems()
  if (!items.length) {
    list.replaceChildren(
      empty('还没有扩展记录', 'history', '去选择歌单', () => {
        location.hash = '#expand'
      }),
    )
    return
  }
  $('clear').hidden = false
  list.innerHTML =
    '<p class="muted">仅保留当前账号在此浏览器中最近 20 次的扩展记录。</p>'
  for (const record of items) {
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
    '<p>清空当前账号在此浏览器中的所有记录和备份？网易云音乐里的歌单将保留。</p>',
    [
      ['取消'],
      [
        '清空',
        () => {
          localStorage.removeItem(storageKey())
          closeDialog()
          showHistory()
        },
        'primary',
      ],
    ],
  )

$('login').disabled = true
try {
  if (local) {
    const { user: current } = await api('session')
    setAccount(current)
  } else {
    setAccount(null)
    configurePages((data) => {
      library = data
      select(null)
      loadLibrary()
      window.scrollTo(0, 0)
    })
  }
} catch (error) {
  setAccount(null)
  toast(error.message)
} finally {
  $('login').disabled = false
}
