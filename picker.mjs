import { ALBUM_TYPES, analyze } from './expand.mjs'
import { createSelection } from './selection.mjs'
import { $, api, cover, escape, empty } from './ui.mjs'
import { icon } from './icons.mjs'

const pageSize = 30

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
  const { source, signal, cache, expired, change, changed } = options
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
  if (!cache.selection) {
    cache.selection = createSelection(result)
    if (cache.previousPicks) {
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
  if (!result.addedCount) notes.push('未发现新增歌曲，可以从原曲中选择。')
  body.innerHTML = `
    ${notes.length ? '<p class="pick-warning">' + escape(notes.join(' ')) + '</p>' : ''}
    ${skippedAlbumsNote(result)}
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
  let { kind = 'all', page = 0 } = cache.pickerView || {}
  query.value = cache.pickerView?.query || ''
  let matches = []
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
    matches = selection.list(kind, query.value)
    const pages = Math.ceil(matches.length / pageSize)
    page = Math.max(0, Math.min(page, pages - 1))
    cache.pickerView = { kind, page, query: query.value }
    const first = page * pageSize
    for (const button of $('pickTabs').children)
      button.setAttribute('aria-pressed', button.dataset.kind === kind)
    $('pickPaging').hidden = pages <= 1
    $('pickPosition').textContent = (page + 1) + ' / ' + pages
    $('pickPrev').disabled = page === 0
    $('pickNext').disabled = page + 1 >= pages
    list.innerHTML = matches.slice(first, first + pageSize).map((song, i) => `
      <li><label>
        <input type="checkbox" data-position="${first + i}" ${selection.has(song) ? 'checked' : ''}>
        ${cover(song.cover, 96)}
        <span class="caption"><strong title="${escape(song.name)}">${escape(song.name)}</strong>
          <span class="muted">${escape(song.artist || '未知歌手')} · ${escape(song.album || '未知专辑')}</span>
        </span>
        ${selection.isOriginal(song) ? '<span class="pick-original">原曲</span>' : '<span class="badge">新增</span>'}
      </label></li>`).join('')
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
    kind = next
    page = 0
    render()
  }
  function move(delta) {
    page += delta
    render()
    $('pickBody').scrollIntoView({ block: 'start' })
    list.querySelector('input')?.focus({ preventScroll: true })
  }
  list.onchange = (event) => {
    const checkbox = event.target
    const index = Number(checkbox.dataset.position)
    if (!matches[index]) return
    selection.toggle(matches[index], checkbox.checked)
    if (kind === 'selected') {
      render()
      const boxes = list.querySelectorAll('input')
      const focus = boxes[Math.min(index - page * pageSize, boxes.length - 1)]
      ;(focus || $('pickTabs').lastElementChild).focus({ preventScroll: true })
    } else update()
  }
  all.onchange = () => {
    selection.setMany(matches, all.checked)
    render()
  }
  $('pickClear').onclick = () => {
    selection.setMany(selection.list('selected'), false)
    render()
  }
  $('pickTabs').onclick = (event) => {
    if (event.target.dataset.kind) filter(event.target.dataset.kind)
  }
  query.oninput = () => filter(kind)
  $('pickPrev').onclick = () => move(-1)
  $('pickNext').onclick = () => move(1)
  render()
}
