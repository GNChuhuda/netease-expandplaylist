import { ALBUM_TYPES, analyze } from './expand.mjs'
import { createSelection } from './selection.mjs'
import { $, api, cover, escape, empty } from './ui.mjs'
import { icon } from './icons.mjs'

const pageSize = 30
const albumsPerPage = 10

export function skippedAlbumsNote({ skippedAlbums }, back) {
  if (!skippedAlbums?.length) return ''
  const where = back ? '点「' + back + '」，在页面上方' : '在上方'
  return `<details class="album-skipped">
    <summary>已跳过 ${skippedAlbums.length} 张专辑的扩展</summary>
    <p>仅跳过新增曲目，原曲仍可用。${where}「额外扩展」勾选对应类型即可。</p>
    <ul>${skippedAlbums.map(album => `<li>${escape(album.name || '未知专辑')} · ${escape(
      album.types.map(type => ALBUM_TYPES[type]).join('、'))}</li>`).join('')}</ul>
  </details>`
}

// All requests here are read-only. Only a snapshot of the checked songs
// can be handed to the existing confirmation and publication flow.
export async function openPicker(options) {
  const { source, signal, cache, expired, change, changed, edited } = options
  const root = $('picker')
  root.innerHTML = `
    <div class="pick-heading">
      <h2>自选歌曲</h2>
      <button class="subtle" id="switchPlaylist">${icon('albums')}换个歌单</button>
    </div>
    <p class="pick-info" id="pickInfo"></p>
    <div id="pickBody"></div>`
  $('switchPlaylist').onclick = change
  $('pickInfo').textContent = source.name
  const body = $('pickBody')
  if (!source.count) {
    body.replaceChildren(empty('这个歌单没有歌曲', 'disc', '换个歌单', change))
    return
  }
  if (!cache.result) {
    body.innerHTML = `<div class="pick-progress">
      <strong id="pickStage" role="status">正在读取原歌单</strong>
      <progress id="pickBar" max="100" value="0" aria-label="分析进度"></progress>
      <p id="pickDetail">正在整理曲目，只读取歌曲和专辑信息。</p>
      <button class="subtle" id="cancelPick">取消分析</button>
    </div>`
    $('cancelPick').onclick = change
    try {
      const result = await analyze({
        source, api, signal,
        albumTypes: cache.albumTypes, albumCache: cache.albumCache,
        onProgress({ stage, done, total, label }) {
          if (signal.aborted) return
          const reading = stage === 'tracks'
          $('pickStage').textContent =
            (reading ? '读取原歌单' : '收集专辑歌曲') + '　' + done + ' / ' + total
          $('pickDetail').textContent = label || '正在整理曲目…'
          $('pickBar').value = (reading ? 0 : 10) + (reading ? 10 : 90) * done / Math.max(1, total)
        },
      })
      if (signal.aborted) return
      cache.result = result
    } catch (error) {
      if (signal.aborted) return
      if (error.status === 401 || error.status === 409) return expired(error)
      body.replaceChildren(empty(error.message, 'alert', '重新分析', () => openPicker(options)))
      return
    }
  }
  const result = cache.result
  const notes = []
  const draft = cache.draft
  const reselecting = !!cache.previousPicks
  if (!cache.selection) {
    cache.selection = createSelection(result, draft?.selectedIds)
    if (draft) {
      const removed = draft.selectedCount - cache.selection.size
      notes.push('已从草稿恢复 ' + cache.selection.size + ' 首勾选。' +
        (removed ? '另有 ' + removed + ' 首不在可选范围内，已跳过。' : ''))
      delete cache.draft
      delete cache.previousPicks
    } else if (cache.previousPicks) {
      cache.selection.setMany(cache.previousPicks, true)
      const removed = cache.previousPicks.length - cache.selection.size
      if (removed) notes.push('已取消 ' + removed + ' 首不再扩展的歌曲。')
      delete cache.previousPicks
    }
  }
  const selection = cache.selection
  $('pickInfo').textContent = '「' + source.name + '」 · ' + result.originalCount +
    ' 首原曲 · ' + result.addedCount + ' 首新增'
  if (result.unavailableCount) notes.push(result.unavailableCount + ' 首原曲无法读取，已跳过。')
  if (result.unavailableAlbums) notes.push(result.unavailableAlbums + ' 张专辑暂无可用曲目。')
  if (result.skippedBackingCount) notes.push('已跳过 ' + result.skippedBackingCount + ' 首伴奏，仅过滤新增曲目。')
  if (!result.addedCount) notes.push('未发现新增歌曲，可以从原曲中选择。')
  body.innerHTML = `
    ${notes.length ? '<p class="pick-warning">' + escape(notes.join(' ')) + '</p>' : ''}
    ${skippedAlbumsNote(result)}
    <div class="pick-view-row">
      <div id="pickView" role="group" aria-label="自选歌曲显示方式">
        <button type="button" data-view="songs">${icon('list')}歌曲视图</button>
        <button type="button" data-view="albums">${icon('albums')}专辑视图</button>
      </div>
      <span id="pickViewHint" class="muted"></span>
    </div>
    <div class="pick-tools">
      <label class="search">${icon('search')}
        <input id="pickQuery" type="search" autocomplete="off"
          placeholder="搜索歌名、歌手或专辑" aria-label="搜索歌名、歌手或专辑" />
      </label>
      <div class="tabs" id="pickTabs" role="group" aria-label="筛选歌曲">
        <button data-kind="all">全部</button><button data-kind="original">原曲</button>
        <button data-kind="added">新增</button><button data-kind="selected">已选</button>
      </div>
    </div>
    <div class="pick-bulk">
      <label><input type="checkbox" id="pickAll"><span id="pickCount"></span></label>
      <span id="pickTotal" role="status"></span>
      <button class="subtle" id="pickClear" title="清空所有已选歌曲">清空</button>
    </div>
    <ul id="pickList" aria-label="扩展后的可选歌曲"></ul>
    <div class="pick-paging" id="pickPaging">
      <button class="subtle" id="pickPrev">上一页</button>
      <span id="pickPosition" aria-live="polite"></span>
      <button class="subtle" id="pickNext">下一页</button>
    </div>`
  const list = $('pickList')
  const query = $('pickQuery')
  const all = $('pickAll')
  const state = cache.pickerView ??= {
    kind: draft?.kind || 'all', query: '', view: draft?.view || 'songs',
    pages: { songs: 0, albums: 0, ...(draft ? { [draft.view]: draft.page || 0 } : {}) }, expanded: new Set(),
  }
  query.value = state.query
  let matches = [], groups = []
  function trackRows(songs, first = 0) {
    return songs.map((song, i) => `
      <li><label>
        <input type="checkbox" data-position="${first + i}" ${selection.has(song) ? 'checked' : ''}>
        ${cover(song.cover, 96)}
        <span class="caption"><strong title="${escape(song.name)}">${escape(song.name)}</strong>
          <span class="muted">${escape(song.artist || '未知歌手')} · ${escape(song.album || '未知专辑')}</span>
        </span>
        ${selection.isOriginal(song) ? '<span class="pick-original">原曲</span>' : '<span class="badge">新增</span>'}
      </label></li>`).join('')
  }
  function albumRow(group, index) {
    const { name, artist, songs, shown, originalCount, known, key } = group
    const partial = shown.length < songs.length
    const label = !known ? '本曲' : partial ? '匹配项' : '整张'
    const open = state.expanded.has(key)
    return `<li data-group="${index}">
      <div class="pick-album-head">
        <label>
          <input type="checkbox" data-select-album aria-label="勾选或取消${label}《${escape(name)}》的 ${shown.length} 首歌曲">
          ${label}
        </label>
        <button type="button" class="pick-album-open" aria-expanded="${open}" aria-controls="albumRows-${index}">
          ${cover(group.cover, 112)}
          <span class="caption">
            <strong title="${escape(name)}">${escape(name)}</strong>
            <span class="muted">${known ? '' : '未关联专辑 · '}${escape(artist)}</span>
            <span class="pick-album-counts">
              <span>原曲 ${originalCount}</span><span>新增 ${songs.length - originalCount}</span>
              <span class="pick-album-selected"></span>
              ${partial ? '<span>匹配 ' + shown.length + ' 首</span>' : ''}
            </span>
          </span>
          ${icon('down')}
        </button>
      </div>
      <ul id="albumRows-${index}" class="pick-album-songs" aria-label="${escape(name)}" ${open ? '' : 'hidden'}>
        ${open ? trackRows(shown) : ''}
      </ul>
    </li>`
  }
  function updateGroup(row) {
    const { songs, shown } = groups[row.dataset.group]
    const count = shown.filter(selection.has).length
    const checkbox = row.querySelector('[data-select-album]')
    checkbox.checked = count === shown.length
    checkbox.indeterminate = count > 0 && count < shown.length
    row.querySelector('.pick-album-selected').textContent = '已选 ' +
      songs.filter(selection.has).length + ' / ' + songs.length
  }
  function update() {
    const checked = matches.filter(selection.has).length
    all.disabled = !matches.length
    all.checked = !!matches.length && checked === matches.length
    all.indeterminate = checked > 0 && checked < matches.length
    $('pickCount').textContent = '全选结果 (' + matches.length + ')'
    $('pickTotal').textContent = '已选 ' + selection.size + ' 首'
    $('pickClear').disabled = !selection.size
    changed()
  }
  function render() {
    const { kind, view } = state
    const albums = view === 'albums'
    matches = selection.list(kind, state.query)
    groups = albums ? selection.albumGroups(matches) : []
    const rows = albums ? groups : matches
    const size = albums ? albumsPerPage : pageSize
    const pages = Math.ceil(rows.length / size)
    const page = Math.max(0, Math.min(state.pages[view], pages - 1))
    state.pages[view] = page
    const first = page * size
    const shown = rows.slice(first, first + size)
    for (const button of $('pickView').children)
      button.setAttribute('aria-pressed', button.dataset.view === view)
    $('pickViewHint').textContent = !albums ? '切换视图会保留勾选。'
      : kind !== 'all' || state.query.trim()
      ? '「匹配项」只勾选或取消筛选出的歌曲。'
      : '点专辑展开曲目，勾选「整张」可选中该专辑的全部可选歌曲。'
    for (const button of $('pickTabs').children)
      button.setAttribute('aria-pressed', button.dataset.kind === kind)
    $('pickPaging').hidden = pages <= 1
    $('pickPosition').textContent = (page + 1) + ' / ' + pages
    $('pickPrev').disabled = page === 0
    $('pickNext').disabled = page + 1 >= pages
    list.setAttribute('aria-label', albums ? '按专辑分组的可选歌曲' : '扩展后的可选歌曲')
    list.innerHTML = albums ? shown.map((group, i) => albumRow(group, first + i)).join('') : trackRows(shown, first)
    if (albums) for (const row of list.children) updateGroup(row)
    if (!matches.length) {
      const li = document.createElement('li')
      li.append(empty(kind === 'selected' && !selection.size ? '还没有勾选歌曲' :
        '没有符合条件的歌曲', 'search', '查看全部歌曲', () => {
          query.value = ''
          filter('all')
        }))
      list.append(li)
    }
    update()
  }
  function filter(next) {
    state.kind = next
    state.query = query.value
    state.pages = { songs: 0, albums: 0 }
    render()
  }
  function move(delta) {
    state.pages[state.view] += delta
    render()
    edited?.()
    $('pickBody').scrollIntoView({ block: 'start' })
    list.querySelector('input')?.focus({ preventScroll: true })
  }
  list.onclick = event => {
    const button = event.target.closest('.pick-album-open')
    if (!button) return
    const group = groups[button.closest('[data-group]').dataset.group]
    const panel = $(button.getAttribute('aria-controls'))
    const open = panel.hidden
    if (open) state.expanded.add(group.key)
    else state.expanded.delete(group.key)
    panel.innerHTML = open ? trackRows(group.shown) : ''
    panel.hidden = !open
    button.setAttribute('aria-expanded', open)
  }
  list.onchange = (event) => {
    const checkbox = event.target
    const row = checkbox.closest('[data-group]')
    const items = row ? groups[row.dataset.group].shown : matches
    if (row && checkbox.hasAttribute('data-select-album')) {
      selection.setMany(items, checkbox.checked)
      for (const input of row.querySelectorAll('[data-position]')) input.checked = checkbox.checked
    } else {
      const song = items[checkbox.dataset.position]
      if (!song) return
      selection.toggle(song, checkbox.checked)
    }
    if (state.kind === 'selected') {
      const index = [...list.querySelectorAll('input')].indexOf(checkbox)
      render()
      const boxes = list.querySelectorAll('input')
      const focus = boxes[Math.min(index, boxes.length - 1)]
      ;(focus || $('pickTabs').lastElementChild).focus({ preventScroll: true })
    } else {
      if (row) updateGroup(row)
      update()
    }
    edited?.()
  }
  all.onchange = () => {
    selection.setMany(matches, all.checked)
    render()
    edited?.()
  }
  $('pickClear').onclick = () => {
    selection.setMany(selection.list('selected'), false)
    render()
    edited?.()
  }
  $('pickTabs').onclick = (event) => {
    if (!event.target.dataset.kind) return
    filter(event.target.dataset.kind)
    edited?.()
  }
  $('pickView').onclick = event => {
    const next = event.target.closest('[data-view]')?.dataset.view
    if (!next || next === state.view) return
    state.view = next
    render()
    edited?.()
  }
  query.oninput = () => filter(state.kind)
  $('pickPrev').onclick = () => move(-1)
  $('pickNext').onclick = () => move(1)
  render()
  if (reselecting || (draft && !options.resume)) edited?.()
}
