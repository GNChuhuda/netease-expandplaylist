import { assessDiscovery, createDiscovery, discover } from './discovery.mjs'
import { splitAlbums } from './evaluation.mjs'
import { createFilterState } from './filter-state.mjs'
import { icon } from './icons.mjs'
import { $, api, cover, dialog, empty, escape, toast } from './ui.mjs'

const percent = n => (n * 100).toFixed(1) + '%'

function progress({ stage, done, total, label }) {
  $('recProgress').value = done / Math.max(1, total)
  $('recStage').textContent = stage === 'tracks'
    ? '读取原歌单 · ' + done + ' / ' + total
    : label + '…'
}

function showEvaluation(result) {
  const { model, baseline, trainCount, heldOutCount, reachableCount, failed } = result
  const row = (title, a, b) => '<tr><th scope="row">' + title + '</th><td>' +
    a + '</td><td>' + b + '</td></tr>'
  const interpretation = !reachableCount
    ? '这次候选里没有留出的歌，无法据此判断两种排序的优劣。'
    : model.hits !== baseline.hits
    ? '本次智能推荐比对照' + (model.hits > baseline.hits ? '多' : '少') +
       '找回 ' + Math.abs(model.hits - baseline.hits) + ' 首。'
    : '两种排序本次找回的数量相同，可以再看命中歌曲的排位。'
  dialog('推荐评估', `
    <p>只用 ${trainCount} 首歌重新推荐。留出的 ${heldOutCount} 首里，
    有 <b>${reachableCount} 首</b>进入候选，智能推荐在前 30 首中找回了 <b>${model.hits} 首</b>。</p>
    <table class="rec-table"><thead><tr><th>前 30 首</th><th>智能推荐</th><th>简单排序</th></tr></thead>
      <tbody>
        ${row('找回率', percent(model.recall), percent(baseline.recall))}
        ${row('排序质量 NDCG', model.ndcg.toFixed(3), baseline.ndcg.toFixed(3))}
        ${row('陌生歌手曲目占比', percent(model.newArtistRate), percent(baseline.newArtistRate))}
        ${row('实际返回', model.count + ' 首', baseline.count + ' 首')}
      </tbody>
    </table>
    <p>${interpretation}${failed ? '部分来源不可用，结果仅供参考。' : ''}</p>
    <p class="muted">两种方法使用同一批候选。简单排序只合并来源名次。找回率越高，找回的留出歌曲越多。NDCG 越接近 1，命中越充分且越靠前。陌生歌手按保留的原曲判断。</p>
    <p class="muted">此测试只评估默认设置对原歌单的还原能力，无法判断你是否喜欢没听过的歌。</p>`,
    [['返回推荐']], { wide: true })
}

function offerEvaluation(state, source, expired) {
  if (state.report) return showEvaluation(state.report)
  let heldOut
  try {
    heldOut = splitAlbums(state.data.originals, state.data.unavailableIds).heldOut
  } catch (error) {
    return dialog('暂不能评估', '<p>' + escape(error.message) + '</p>', [['知道了']])
  }
  async function start() {
    const signal = dialog('正在评估推荐', `
      <div class="progress">${icon('sparkles')}<strong id="recStage">重新收集候选</strong>
        <progress id="recProgress" max="1" value="0"></progress><p>仅作比较，当前勾选不会改变。</p></div>`,
      [['取消评估']])
    try {
      const report = await assessDiscovery({ data: state.data, api, source, signal, onProgress: progress })
      if (signal.aborted) return
      state.report = report
      showEvaluation(report)
    } catch (error) {
      if (signal.aborted) return
      if (error.status === 401 || error.status === 409) return expired(error)
      dialog('评估未完成', '<p>' + escape(error.message) + '</p>', [['返回推荐']])
    }
  }
  dialog('评估推荐', `
    <p>按专辑暂时留出 ${heldOut.length} 首歌，用其余有专辑信息的曲目重新查询候选，看看能找回多少首。</p>
    <p>比较均衡模式和简单排序的前 30 首结果。评估不使用账号过滤或勾选结果，会另行查询公开曲目信息，不会改动歌单或上传评分。</p>`,
    [['取消'], ['开始评估', start, 'primary']])
}

export async function openDiscovery(options) {
  const { source, cache, signal, expired, change, changed } = options
  const root = $('picker')
  root.innerHTML = `
    <div class="pick-heading">
      <h2>智能推荐</h2>
      <button class="subtle" id="switchPlaylist">${icon('albums')}换个歌单</button>
    </div>
    <p class="pick-info" id="pickInfo"></p>
    <div id="pickBody"></div>`
  $('pickInfo').textContent = source.name
  $('switchPlaylist').onclick = change
  const body = $('pickBody')
  if (!source.count) {
    body.append(empty('这个歌单没有歌曲', 'disc', '换个歌单', change))
    return
  }
  if (!cache.discovery) {
    body.innerHTML = `<div class="pick-progress">
      <strong id="recStage" role="status">正在读取原歌单</strong>
      <progress id="recProgress" max="1" value="0" aria-label="推荐进度"></progress>
      <p>只查询曲目信息，推荐在当前浏览器生成。</p>
      <button class="subtle" id="cancelPick">取消推荐</button>
    </div>`
    $('cancelPick').onclick = change
    try {
      const data = await discover({ api, source, signal, onProgress: progress })
      if (signal.aborted) return
      cache.discovery = createDiscovery(data)
    } catch (error) {
      if (signal.aborted) return
      if (error.status === 401 || error.status === 409) return expired(error)
      body.replaceChildren(empty(error.message, 'alert', '重新推荐', () => openDiscovery(options)))
      return
    }
  }
  const state = cache.discovery
  const { data, options: prefs, picked } = state
  $('pickInfo').textContent = source.name + ' · ' + data.originals.length + ' 首原曲 · ' +
    data.seedCount + ' 首代表曲'
  const warnings = []
  if (data.unavailableCount) warnings.push(data.unavailableCount + ' 首原曲详情缺失，已跳过。')
  if (data.failed) warnings.push('部分来源暂不可用，已用其余来源推荐。')
  body.innerHTML = `
    ${warnings.length ? '<p class="pick-warning">' + escape(warnings.join(' ')) + '</p>' : ''}
    <div class="rec-controls">
      <div class="rec-line">
        <label for="exploration">探索程度 <output id="recMood" for="exploration"></output></label>
        <label>每批 <select id="recLimit" aria-label="每批推荐数量">
          <option value="10">10 首</option><option value="30">30 首</option><option value="50">50 首</option>
        </select></label>
      </div>
      <input id="exploration" type="range" min="0" max="100" step="5" />
      <div class="rec-line rec-range"><span>熟悉口味</span><span>探索新歌手</span></div>
      <div class="rec-checks">
        <label><input type="checkbox" id="excludeAlbums" />跳过原专辑</label>
        <label><input type="checkbox" id="onlyNewArtists" />只看原歌单外的歌手</label>
      </div>
      <p class="rec-note">推荐不含原曲。换批或调整探索程度时会保留勾选。</p>
      <fieldset class="rec-filters" id="recFilters">
        <legend>${icon('shield')}按我的账号排除</legend>
        <p class="rec-note" id="recScope">勾选才通过拾音云端向网易云查询对应记录。听过的歌曲和歌手共用最近播放与听歌排行，无法覆盖全部历史。</p>
        <div class="rec-options" aria-describedby="recScope">
          <label><input type="checkbox" autocomplete="off" data-exclude="heard">听过的歌</label>
          <label><input type="checkbox" autocomplete="off" data-exclude="artists">听过的歌手</label>
          <label><input type="checkbox" autocomplete="off" data-exclude="likes">已红心的歌</label>
          <label><input type="checkbox" autocomplete="off" data-exclude="albums">已收藏的专辑</label>
        </div>
        <p class="rec-note">仅过滤推荐，命中的已选推荐会取消勾选。离开当前推荐列表时清空过滤记录。</p>
        <div id="recCoverage" role="status"></div>
      </fieldset>
    </div>
    <div class="rec-line rec-tools">
      <div class="tabs" id="recTabs" role="group" aria-label="推荐列表">
        <button id="showBatch">本批推荐</button>
        <button id="showPicked">已选</button>
      </div>
      <button class="subtle" id="evaluate">${icon('sliders')}评估推荐</button>
    </div>
    <div class="pick-bulk" id="recBulk">
      <label><input type="checkbox" id="recAll" /><span id="recAllText">全选本批</span></label>
      <span id="recTotal" role="status"></span>
      <button class="subtle" id="nextBatch">${icon('refresh')}换一批</button>
      <button class="subtle" id="firstBatch" hidden>回到首批</button>
    </div>
    <ul id="pickList" class="rec-list"></ul>
    <p class="rec-foot" id="recFoot"></p>`
  const summary = $('pickSummary')
  // The creation option belongs with the name and visibility settings.
  const include = document.createElement('label')
  include.className = 'rec-include'
  include.innerHTML = '<input type="checkbox" />同时保留原曲'
  summary.after(include)
  signal.addEventListener('abort', () => include.remove(), { once: true })
  const toggle = include.querySelector('input')
  toggle.checked = state.includeOriginals
  toggle.onchange = () => { state.includeOriginals = toggle.checked; changed() }
  $('evaluate').onclick = () => offerEvaluation(state, source, expired)
  let selectedOnly = false
  const all = $('recAll')
  const list = $('pickList')
  const range = $('exploration')
  const limit = $('recLimit')
  const shown = () => selectedOnly ? [...picked.values()] : state.batch
  function update() {
    const rows = shown()
    const count = rows.filter(song => picked.has(Number(song.id))).length
    all.checked = count > 0 && count === rows.length
    all.indeterminate = count > 0 && count < rows.length
    all.disabled = !rows.length
    $('showBatch').textContent = '本批推荐 ' + state.batch.length
    $('showPicked').textContent = '已选 ' + state.size
    $('recTotal').textContent = '已选 ' + state.size + ' 首'
    changed()
  }
  function render() {
    const rows = shown()
    $('showBatch').setAttribute('aria-pressed', !selectedOnly)
    $('showPicked').setAttribute('aria-pressed', selectedOnly)
    $('nextBatch').hidden = selectedOnly
    $('nextBatch').disabled = !state.batch.length
    $('firstBatch').hidden = selectedOnly || !state.hasPrevious
    $('recAllText').textContent = selectedOnly ? '全部已选' : '全选本批'
    list.innerHTML = rows.map((song, index) => `
      <li><label>
        <input type="checkbox" data-row="${index}" ${picked.has(Number(song.id)) ? 'checked' : ''} />
        ${cover(song.cover, 96)}
        <span class="caption">
          <strong>${escape(song.name)}</strong>
          <span class="muted">${escape(song.artist || '未知歌手')} · ${escape(song.album || '未知专辑')}</span>
          <span class="rec-reason">${escape(song.reason)}</span>
        </span>
        ${song.newArtist ? '<span class="badge">歌单外歌手</span>' : ''}
      </label></li>`).join('')
    if (!rows.length) {
      const li = document.createElement('li')
      li.append(empty(selectedOnly ? '还没有勾选歌曲。' : '没有符合条件的候选。试试调整筛选条件或换一张歌单。'))
      list.append(li)
    }
    $('recFoot').textContent = selectedOnly ? '已选会跨批保留。取消勾选可移除歌曲。'
      : '本批 ' + rows.length + ' 首，其中 ' + rows.filter(s => s.newArtist).length +
        ' 首来自原歌单未出现的歌手。' + (rows.length < prefs.limit ? '符合条件的歌曲不足，不用重复曲目补齐。' : '')
    update()
  }
  function changeBatch(reset = false) {
    selectedOnly = false
    state.refresh(reset)
    render()
  }
  // Account data lives only for the current view. The regular recommendation
  // path and evaluation never request it, even after a previous opt-in.
  const filters = createFilterState()
  const controls = [...$('recFilters').querySelectorAll('[data-exclude]')]
  const labels = { heard: '听过的歌', artists: '听过的歌手', likes: '红心歌曲', albums: '收藏专辑' }
  const status = $('recCoverage')
  function updateControls(note = '') {
    const counts = []
    let partial = false
    for (const control of controls) {
      const key = control.dataset.exclude
      control.checked = filters.active(key)
      control.disabled = state.filtering
      const coverage = filters.coverage(key)
      if (coverage) {
        counts.push(labels[key] + ' ' + coverage.count)
        partial ||= coverage.partial
      }
    }
    $('evaluate').disabled = state.filtering
    status.textContent = [
      counts.length ? '已查到 ' + counts.join(' · ') + '。' : '',
      partial ? '部分记录未返回，只能排除已查到的内容。' : '',
      note,
    ].join('')
    changed()
  }
  signal.addEventListener('abort', () => {
    const applied = controls.some(el => filters.active(el.dataset.exclude))
    filters.clear()
    state.filtering = false
    if (applied) state.setExclusions(undefined)
  }, { once: true })
  for (const control of controls) {
    control.onchange = async () => {
      if (signal.aborted || state.filtering) return
      const key = control.dataset.exclude
      const requested = control.checked
      state.filtering = true
      updateControls('正在更新' + labels[key] + '…')
      let note = ''
      try {
        await filters.change(key, requested, { api, signal })
        if (signal.aborted) return
        const removed = state.setExclusions(filters.exclusions())
        if (removed) note = '已取消勾选 ' + removed + ' 首不符合条件的推荐。'
        selectedOnly = false
        render()
      } catch (error) {
        if (signal.aborted) return
        if (error.status === 401 || error.status === 409) return expired(error)
        note = labels[key] + '过滤未更改。' +
          (error.status === 429 ? '操作频繁，请稍后再试。' : '未能读取有效记录，请稍后重试。')
      } finally {
        if (!signal.aborted) {
          state.filtering = false
          updateControls(note)
        }
      }
    }
  }
  updateControls()
  list.onchange = e => {
    const song = shown()[Number(e.target.dataset.row)]
    if (!song) return
    state.toggle(song, e.target.checked)
    if (selectedOnly) render()
    else update()
  }
  all.onchange = () => {
    for (const song of shown()) state.toggle(song, all.checked)
    render()
  }
  $('showBatch').onclick = () => { selectedOnly = false; render() }
  $('showPicked').onclick = () => { selectedOnly = true; render() }
  $('nextBatch').onclick = () => {
    if (!state.next()) return toast('本次候选已看完，试试调整筛选条件。')
    render()
    $('recBulk').scrollIntoView({ block: 'start' })
  }
  $('firstBatch').onclick = () => changeBatch(true)
  range.value = prefs.exploration
  function mood() {
    const label = range.value < 35 ? '熟悉' : range.value > 65 ? '探索' : '均衡'
    $('recMood').textContent = label + ' · ' + range.value
    range.setAttribute('aria-valuetext', $('recMood').textContent)
  }
  mood()
  range.oninput = mood
  range.onchange = () => { prefs.exploration = Number(range.value); changeBatch(true) }
  limit.value = String(prefs.limit)
  limit.onchange = () => { prefs.limit = Number(limit.value); changeBatch(true) }
  for (const key of ['onlyNewArtists', 'excludeAlbums']) {
    $(key).checked = prefs[key]
    $(key).onchange = () => { prefs[key] = $(key).checked; changeBatch(true) }
  }
  render()
}
