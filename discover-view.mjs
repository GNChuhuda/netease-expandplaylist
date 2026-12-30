import { assessDiscovery, createDiscovery, defaultPreferences, discover } from './discovery.mjs'
import { splitAlbums } from './evaluation.mjs'
import { createFilterState } from './filter-state.mjs'
import { PROFILES, profileKey } from './profiles.mjs'
import { loadFusion } from './fusion-view.mjs'
import { icon } from './icons.mjs'
import { $, api, closeDialog, cover, dialog, empty, escape, prefetchCatalog, toast } from './ui.mjs'

const percent = n => (n * 100).toFixed(1) + '%'
const labels = { heard: '听过的歌', artists: '听过的歌手', likes: '红心歌曲', albums: '收藏专辑' }
const switches = ['excludeAlbums', 'onlyNewArtists', 'balanced']
const axes = [
  { key: 'recentPercent', name: '年代', left: '老歌', right: '新歌' },
  { key: 'lowPercent', name: '热度', left: '热门', right: '低热度' },
]

function readPreferences(ratios) {
  return {
    profile: profileKey($('recProfile').dataset.value),
    exploration: Number($('exploration').value), limit: Number($('recLimit').value),
    ...Object.fromEntries(switches.map(key => [key, $(key).checked])),
    ...ratios.values,
  }
}

function setupProfiles(current) {
  const picker = $('recProfile')
  function choose(value) {
    const key = profileKey(value)
    picker.dataset.value = key
    for (const button of picker.querySelectorAll('button'))
      button.setAttribute('aria-pressed', String(button.dataset.profile === key))
    $('profileHint').textContent = PROFILES[key].description +
      (key !== 'default' ? ' 匹配不足时会补入其他相关歌曲。' : '')
  }
  choose(current)
  picker.onclick = event => {
    const button = event.target.closest('[data-profile]')
    if (!button || picker.disabled || picker.dataset.value === button.dataset.profile) return
    choose(button.dataset.profile)
    picker.onchange?.()
  }
}

function ratioLabels({ left, right }, value) {
  return value == null ? [left, right] : [left + ' ' + (100 - value) + '%', right + ' ' + value + '%']
}

function setupRatios(defaults) {
  const mode = $('balanced')
  const panel = $('balanceTargets')
  const reset = $('resetRatios')
  const values = {}
  const controls = {
    values,
    lock(busy) {
      for (const { key } of axes) $(key).disabled = busy
      reset.disabled = busy || axes.every(({ key }) => values[key] == null)
    },
  }
  function showPanel() {
    panel.hidden = !mode.checked
    $('balanceHint').hidden = mode.checked
  }
  function paint(axis, value) {
    const { key } = axis
    const labels = ratioLabels(axis, value)
    $(key + 'Left').textContent = labels[0]
    $(key + 'Right').textContent = labels[1]
    $(key + 'Auto').hidden = value != null
    $(key).setAttribute('aria-valuetext', value == null ? '自动，按回车设为各半' : labels.join('，'))
  }
  function restore(settings) {
    for (const axis of axes) {
      const { key } = axis
      values[key] = settings[key] ?? null
      $(key).value = String(values[key] ?? 50)
      paint(axis, values[key])
    }
    controls.lock(false)
  }
  mode.addEventListener('change', showPanel)
  showPanel()
  restore(defaults)
  for (const axis of axes) {
    const { key } = axis
    const slider = $(key)
    function commit() {
      const value = Number(slider.value)
      if (slider.disabled || value === values[key]) return
      values[key] = value
      paint(axis, value)
      reset.disabled = false
      controls.onchange?.()
    }
    // Dragging only previews. A centered click in auto mode has no native change.
    slider.oninput = () => paint(axis, Number(slider.value))
    slider.onchange = slider.onclick = commit
    slider.onkeydown = e => {
      if (e.key === 'Enter' && values[key] == null) {
        e.preventDefault()
        commit()
      }
    }
  }
  reset.onclick = () => {
    restore({})
    controls.onchange?.()
  }
  return controls
}

function progress({ stage, done, total, label, sourceIndex, sourceCount }) {
  if (sourceCount) {
    $('recProgress').value = (sourceIndex + done / Math.max(1, total)) / sourceCount
    $('recStage').textContent = '读取第 ' + (sourceIndex + 1) + ' / ' + sourceCount + ' 张歌单 · ' + done + ' / ' + total
    return
  }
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
    <p>比较默认推荐和简单排序的前 30 首结果。评估不启用均衡发现，也不使用账号过滤或勾选结果。会另行查询公开曲目信息，不会改动歌单或上传评分。</p>`,
    [['取消'], ['开始评估', start, 'primary']])
}

export async function openDiscovery(options) {
  const { source, cache, signal, expired, change } = options
  const root = $('picker')
  root.innerHTML = `
    <div class="pick-heading">
      <h2>${source.fusion ? '融合推荐' : '智能推荐'}</h2>
      <button class="subtle" id="switchPlaylist">${icon('albums')}${source.fusion ? '调整来源' : '换个歌单'}</button>
    </div>
    <p class="pick-info" id="pickInfo"></p>
    <div id="pickBody"></div>`
  $('pickInfo').textContent = source.name + ' · ' + source.count + ' 首' + (source.fusion ? '（去重前）' : '')
  $('switchPlaylist').onclick = change
  const body = $('pickBody')
  if (!source.count) {
    body.append(empty('这个歌单没有歌曲', 'disc', '换个歌单', change))
    return
  }
  const saved = cache.savedDiscovery
  const draft = cache.draft
  const defaults = saved?.options || draft?.preferences || defaultPreferences
  const weightTotal = source.fusion?.weights.reduce((a, b) => a + b, 0)
  const share = weight => {
    const percent = 100 * weight / weightTotal
    return percent < 0.1 ? '&lt;0.1' : Number(percent.toFixed(1))
  }
  body.innerHTML = `
    <div class="rec-controls">
      ${source.fusion ? `<details class="fusion-context"><summary>查看推荐来源与权重</summary>
        <ol>${source.fusion.sources.map((item, i) => '<li>' + escape(item.name) + ' · ' +
          share(source.fusion.weights[i]) + '%</li>').join('')}</ol>
        <p class="rec-note">按歌单偏好寻找候选。开启均衡发现后优先满足年代和热度目标。不会强制按比例凑数。</p></details>` : ''}
      <fieldset id="recProfile" aria-describedby="profileHint">
        <legend>推荐模式</legend>
        <div>${Object.entries(PROFILES).map(([key, {label, description}]) =>
          '<button type="button" data-profile="' + key + '" title="' + escape(description) + '">' +
          escape(label) + '</button>').join('')}</div>
        <p id="profileHint" aria-live="polite"></p>
      </fieldset>
      <div class="rec-line">
        <label for="exploration">探索程度 <output id="recMood" for="exploration"></output></label>
        <label>每批 <select id="recLimit" aria-label="每批推荐数量">
          <option value="10">10 首</option><option value="30">30 首</option><option value="50">50 首</option>
          <option value="100">100 首</option>
        </select></label>
      </div>
      <input id="exploration" type="range" min="0" max="100" step="5" />
      <div class="rec-line rec-range"><span>熟悉口味</span><span>探索新歌手</span></div>
      <div class="rec-checks">
        <label><input type="checkbox" id="excludeAlbums" />跳过原专辑</label>
        <label><input type="checkbox" id="onlyNewArtists" />只看原歌单外的歌手</label>
        <label><input type="checkbox" id="balanced" aria-controls="balanceTargets" aria-describedby="balanceHint" />均衡发现</label>
      </div>
      <p class="rec-note" id="balanceHint">均衡发现尽量兼顾新老歌和不同热度，曲风参考原曲与公开歌单标签。</p>
      <section id="balanceTargets" hidden aria-labelledby="ratioHeading">
        <div class="rec-line">
          <strong id="ratioHeading">目标比例</strong>
          <button type="button" id="resetRatios">恢复自动</button>
        </div>
        <div class="balance-sliders">
          ${axes.map(({ key, name, left, right }) => `
            <div>
              <div class="rec-line" aria-hidden="true">
                <span id="${key}Left"></span><span id="${key}Auto" class="ratio-auto">自动</span>
                <span id="${key}Right"></span>
              </div>
              <input type="range" id="${key}" min="0" max="100" step="5" value="50" autocomplete="off"
                aria-label="${name}目标比例，左侧${left}，右侧${right}" aria-describedby="ratioHint" />
            </div>`).join('')}
        </div>
        <p class="rec-note" id="ratioHint">点滑块正中设为各半。低热度仅作小众参考。尽量按目标搭配，候选不足时用中间档或资料不全的歌曲补位。</p>
      </section>
      <p class="rec-note" id="recPolicy">${saved ? '将接着上次的进度推荐，请重新选择账号过滤条件。' : '先筛选候选歌曲，再按你的偏好排序。开始后也可以调整条件。'}</p>
      <div id="prefetchBox" hidden>
        <div class="rec-line">
          <span id="prefetchStatus"></span>
          <button class="subtle" id="prefetchToggle">暂停预查</button>
        </div>
        <progress id="prefetchProgress" aria-label="后台预查进度"></progress>
      </div>
      <fieldset class="rec-filters" id="recFilters">
        <legend>${icon('shield')}按我的账号排除</legend>
        <p class="rec-note" id="recScope">可选。点「开始智能推荐」后，才通过拾音云端查询你勾选的记录。听歌过滤参考最近播放、周榜和总榜，无法覆盖全部历史。</p>
        <div class="rec-options" aria-describedby="recScope">
          <label><input type="checkbox" autocomplete="off" data-exclude="heard">听过的歌</label>
          <label><input type="checkbox" autocomplete="off" data-exclude="artists">听过的歌手</label>
          <label><input type="checkbox" autocomplete="off" data-exclude="likes">已红心的歌</label>
          <label><input type="checkbox" autocomplete="off" data-exclude="albums">已收藏的专辑</label>
        </div>
        <p class="rec-note" id="recManualHint" hidden>点「听过了」可立即排除推荐中的歌曲或歌手。已选歌曲会保留，离开推荐页会清空排除记录。</p>
        <div id="recCoverage" role="status"></div>
      </fieldset>
      <div class="rec-line" id="recManual" hidden>
        <span id="manualCount"></span>
        <button class="subtle" id="clearManual">清除手动排除</button>
      </div>
      <div id="discoverySetup">
        <button type="button" class="primary big" id="startDiscovery">${icon('sparkles')}开始智能推荐</button>
        <div class="pick-progress" id="discoveryLoading" hidden>
          <strong id="recStage" role="status"></strong>
          <progress id="recProgress" max="1" aria-label="推荐进度"></progress>
          <button type="button" class="subtle" id="cancelPick">取消推荐</button>
        </div>
      </div>
    </div>`
  const range = $('exploration')
  const limit = $('recLimit')
  const controls = [...$('recFilters').querySelectorAll('[data-exclude]')]
  const start = $('startDiscovery')
  const loading = $('discoveryLoading')
  const status = $('recCoverage')
  if (draft) $('recPolicy').textContent = '草稿含 ' + draft.selectedCount +
    ' 首勾选。点「开始智能推荐」读取来源并恢复已看批次和勾选。账号过滤和手动排除未保存，新设置只影响后续推荐。'
  range.value = defaults.exploration
  limit.value = String(defaults.limit)
  for (const key of switches) $(key).checked = !!defaults[key]
  const ratios = setupRatios(defaults)
  setupProfiles(defaults.profile)
  for (const control of controls) control.checked = false
  function mood() {
    const label = range.value < 35 ? '熟悉' : range.value > 65 ? '探索' : '适中'
    $('recMood').textContent = label + ' · ' + range.value
    range.setAttribute('aria-valuetext', $('recMood').textContent)
  }
  mood()
  range.oninput = mood

  let attempt
  const cancel = () => attempt?.abort()
  $('cancelPick').onclick = cancel
  signal.addEventListener('abort', cancel, { once: true })
  function busy(value) {
    start.hidden = start.disabled = value
    loading.hidden = !value
    ratios.lock(value)
    for (const control of [...controls, range, limit, $('recProfile'), ...switches.map($)])
      control.disabled = value
  }
  start.onclick = async () => {
    if (attempt || signal.aborted) return
    const preferences = readPreferences(ratios)
    const requested = controls.filter(el => el.checked).map(el => el.dataset.exclude)
    const filters = createFilterState()
    attempt = new AbortController()
    const run = attempt.signal
    status.textContent = ''
    $('recProgress').removeAttribute('value')
    busy(true)
    run.addEventListener('abort', filters.clear, { once: true })
    let readingKey
    try {
      // Resolve the requested account scopes before reading the playlist.
      // Both listening controls share one request, never a permissive fallback.
      for (const key of requested) {
        readingKey = key
        $('recStage').textContent = '正在读取' + labels[key] + '…'
        await filters.change(key, true, { api, signal: run })
      }
      readingKey = undefined
      $('recStage').textContent = '正在读取原歌单'
      const request = { api, source, signal: run, onProgress: step => { if (!run.aborted) progress(step) } }
      const inputs = !saved && source.fusion ? await loadFusion(request) : {}
      if (run.aborted) return
      const data = saved?.data || await discover({ ...request, ...inputs, profile: preferences.profile })
      if (run.aborted) return
      const exclusions = filters.exclusions()
      if (saved) {
        Object.assign(saved.options, preferences)
        saved.setExclusions(exclusions)
        cache.discovery = saved
        delete cache.savedDiscovery
      } else {
        cache.discovery = createDiscovery(data, { preferences, exclusions, draft })
        delete cache.draft
      }
    } catch (error) {
      if (run.aborted) return
      if (error.status === 401 || error.status === 409) return expired(error)
      status.textContent = readingKey
        ? '未能读取「' + labels[readingKey] + '」。请稍后重试，或取消勾选这项再开始。'
        : error.message || '推荐未完成，请稍后重试。'
      return
    } finally {
      run.removeEventListener('abort', filters.clear)
      if (!cache.discovery) filters.clear()
      if (!signal.aborted) {
        busy(false)
        if (run.aborted) status.textContent = '已取消推荐，筛选设置已保留。'
      }
      attempt = null
    }
    signal.removeEventListener('abort', cancel)
    $('discoverySetup').remove()
    showRecommendations(options, filters, ratios, draft)
    if (draft && !options.resume) options.edited?.()
    $('recBulk').scrollIntoView({ block: 'nearest' })
  }
  // Only a click on the signed-in browser's "continue" button can request
  // this path. A portable file never triggers a recommendation by itself.
  if (options.resume && draft) return start.onclick()
}

function showRecommendations({ cache, signal, expired, source, changed, edited, resume }, filters, ratios, draft) {
  const state = cache.discovery
  const { data, options: prefs, picked } = state
  const warnings = []
  if (draft) {
    const missing = draft.selectedCount - state.size
    warnings.push('已恢复 ' + state.size + ' 首勾选。' +
      (missing ? '另有 ' + missing + ' 首已在原歌单里或不可用。' : '') +
      '旧批次显示保存时的信息。' + (resume ? '账号过滤和手动排除已重置。' : '点「本批推荐」可继续挑选。'))
  }
  if (data.unavailableCount) warnings.push(data.unavailableCount + ' 首原曲详情缺失，已跳过。')
  if (data.failed) warnings.push('部分来源暂不可用，已用其余来源推荐。')
  const policy = $('recPolicy')
  policy.setAttribute('role', 'status')
  function showPolicy() {
    if (state.hasForward) {
      policy.textContent = '正在回看第 ' + state.number + ' 批，可直接补选。' +
        (state.settingsPending ? '新条件将在第 ' + (state.latestNumber + 1) + ' 批生效。' :
          '点批次数字可直接跳转，或点「回到最新」返回第 ' + state.latestNumber + ' 批。')
      return
    }
    policy.textContent = state.settingsPending
      ? '新条件将在下一批生效。本批保持不变，换批后已选歌曲也会保留。'
      : state.hasPrevious
      ? '点批次数字可查看每批已选数量，跳回漏选的批次补选。'
      : '挑歌时自动准备下一批。筛选只影响推荐，已选歌曲会保留。首次换批会等所有原曲查完。'
  }
  $('recScope').textContent = '勾选才通过拾音云端查询对应记录。听歌过滤参考最近播放、周榜和总榜，无法覆盖全部历史。'
  $('recManualHint').hidden = false
  $('pickBody').insertAdjacentHTML('beforeend', `
    ${warnings.length ? '<p class="pick-warning">' + escape(warnings.join(' ')) + '</p>' : ''}
    <div class="rec-line rec-tools">
      <div class="tabs" id="recTabs" role="group" aria-label="推荐列表">
        <button id="showBatch">本批推荐</button>
        <button id="showPicked">已选</button>
      </div>
      <div class="rec-actions">
        <button class="subtle" id="firstBatch" hidden title="按最新条件重排，清空已看批次，保留勾选">重排首批</button>
        <button class="subtle" id="evaluate">${icon('sliders')}评估推荐</button>
      </div>
    </div>
    <div class="pick-bulk" id="recBulk">
      <label><input type="checkbox" id="recAll" /><span id="recAllText">全选本批</span></label>
      <span id="recTotal" role="status"></span>
      <div id="batchNav" role="group" aria-label="浏览推荐批次">
        <button class="subtle" id="prevBatch">${icon('down')}上一批</button>
        <span class="batch-jump">
          <span id="batchPosition" aria-hidden="true"></span>${icon('down')}
          <select id="batchJump" aria-label="跳转到已看批次" autocomplete="off"></select>
        </span>
        <button class="subtle" id="nextBatch"></button>
        <button class="subtle" id="latestBatch" hidden>回到最新</button>
      </div>
      <button class="subtle" id="stopBatch" hidden>取消查找</button>
      <progress id="scanProgress" hidden aria-label="原曲查询进度"></progress>
      <span id="recNotice" role="status"></span>
    </div>
    <details id="balanceStats" hidden>
      <summary><strong>均衡发现</strong><span id="balanceYears"></span><span id="balanceHeat"></span></summary>
      <p id="batchTargets"></p>
      <p class="rec-note">老歌的发行年份距今至少 10 年，新歌在今年或前两个自然年发行。网易云热度 90–100 算热门，1–50 算低热度。低热度不一定是小众歌曲。</p>
      <p class="rec-note">实际比例随候选而变。年代和热度分开统计，同一首歌可同时计入两项。中间档或资料不详的项目不计入对应数量。<span id="balanceMissing"></span></p>
    </details>
    <ul id="pickList" class="rec-list"></ul>
    <p class="rec-foot" id="recFoot"></p>`)
  const summary = $('pickSummary')
  // The creation option belongs with the name and visibility settings.
  const include = document.createElement('label')
  include.className = 'rec-include'
  include.innerHTML = '<input type="checkbox" />同时保留原曲'
  summary.after(include)
  signal.addEventListener('abort', () => include.remove(), { once: true })
  const toggle = include.querySelector('input')
  toggle.checked = state.includeOriginals
  toggle.onchange = () => { state.includeOriginals = toggle.checked; changed(); edited?.() }
  $('evaluate').onclick = () => offerEvaluation(state, source, expired)
  $('evaluate').hidden = !!source.fusion
  let selectedOnly = !!draft && state.size > 0 && (!resume || draft.selectedOnly)
  let refill
  let background
  let startTimer
  let manualDialog
  const notice = $('recNotice')
  const scan = $('scanProgress')
  function updateCoverage() {
    $('pickInfo').textContent = source.name + ' · 相似歌曲已查 ' + data.seedCount + ' / ' +
      data.originals.length + ' 首原曲 · 本批参考 ' + state.sourceCount + ' 首 · ' +
      PROFILES[profileKey(state.profile)].label
  }
  const prefetchBox = $('prefetchBox')
  const prefetchStatus = $('prefetchStatus')
  const prefetchProgress = $('prefetchProgress')
  const prefetchToggle = $('prefetchToggle')
  const nextButton = $('nextBatch')
  let preparationText = ''
  let paused = false
  function syncPreparation() {
    // Hide old results until a requested account filter has been resolved.
    prefetchBox.hidden = state.filtering || !!refill || !preparationText
    prefetchStatus.textContent = state.hasForward
      ? preparationText.replace('下一批', '第 ' + (state.latestNumber + 1) + ' 批')
      : preparationText
    nextButton.title = state.hasForward ? '查看已生成的第 ' + (state.number + 1) + ' 批'
      : prefetchBox.hidden ? '' : preparationText
  }
  function showPreparation(message) {
    if (signal.aborted || refill) return
    updateCoverage()
    const count = state.preparedCount
    prefetchToggle.hidden = count !== null || (!background && !paused)
    prefetchToggle.textContent = background ? '暂停预查' : '继续预查'
    if (count !== null) {
      message = count ? '下一批已备好 · ' + count + ' 首' : '暂未找到新歌，可调整筛选条件。'
      prefetchProgress.max = 1
      prefetchProgress.value = 1
    } else if (state.needsScan) {
      message += ' · ' + data.seedCount + ' / ' + data.originals.length + ' 首原曲'
      prefetchProgress.max = data.originals.length
      prefetchProgress.value = data.seedCount
    } else if (paused) {
      prefetchProgress.value = 0
    } else {
      prefetchProgress.removeAttribute('value')
    }
    preparationText = message || ''
    syncPreparation()
  }
  function schedulePreparation() {
    clearTimeout(startTimer)
    if (signal.aborted || refill || background || paused) return
    showPreparation('正在准备下一批')
    // Let the current list paint first. Only a new batch or changed rules
    // can schedule another run, never a completed prefetch or a song pick.
    startTimer = setTimeout(prepare, 80)
  }
  async function prepare() {
    if (signal.aborted || refill || background || state.preparedCount !== null) return
    paused = false
    const job = new AbortController()
    background = job
    showPreparation('正在准备下一批')
    let status
    try {
      await state.prefetch({
        api: prefetchCatalog, signal: job.signal,
        onProgress({ label }) {
          if (background !== job || job.signal.aborted) return
          showPreparation(label.includes('等待') ? label : '正在准备下一批')
        },
      })
    } catch (error) {
      // An earlier read must not interrupt an active filter, dialog or write.
      // A foreground retry will check the current session if it has expired.
      if (!refill) paused = true
      status = job.signal.aborted ? '预查已暂停' : error.status === 429
        ? '预查已限流，请稍后继续' : '预查中断，可继续'
    } finally {
      if (background === job) {
        background = null
        showPreparation(status)
      }
    }
  }
  prefetchToggle.onclick = () => {
    if (background) background.abort()
    else prepare()
  }
  const all = $('recAll')
  const list = $('pickList')
  const range = $('exploration')
  const limit = $('recLimit')
  const batchJump = $('batchJump')
  const shown = () => selectedOnly ? [...picked.values()] : state.batch
  function syncBatchJump(busy) {
    // Only visited batches are destinations. Keep the same native control
    // when moving through history, and drop stale options after a reset.
    const latest = state.latestNumber
    if (batchJump.childElementCount > latest) batchJump.replaceChildren()
    for (let n = batchJump.childElementCount + 1; n <= latest; n++) {
      const option = document.createElement('option')
      option.value = String(n)
      batchJump.append(option)
    }
    batchJump.disabled = busy || selectedOnly || latest === 1
    batchJump.value = String(state.number)
    batchJump.title = latest === 1 ? '目前只看过第一批' : '查看每批已选数量，选择批次跳转'
    batchJump.setAttribute('aria-label', '跳转到已看批次，已看至第 ' + latest + ' 批')
    $('batchPosition').textContent = state.number + ' / ' + latest
  }
  function syncNavigation() {
    const busy = !!refill || state.filtering
    $('batchNav').hidden = selectedOnly
    $('prevBatch').disabled = busy || !state.hasPrevious
    $('latestBatch').hidden = !state.hasForward
    $('latestBatch').disabled = busy
    $('firstBatch').hidden = !!refill || selectedOnly || state.latestNumber === 1
    syncBatchJump(busy)
    nextButton.disabled = busy || (!state.hasForward && !canSwitch())
    if (state.hasForward) {
      nextButton.innerHTML = '下一批' + icon('down')
      nextButton.removeAttribute('aria-describedby')
    } else {
      nextButton.innerHTML = icon('refresh') + '换一批'
      nextButton.setAttribute('aria-describedby', 'prefetchStatus')
    }
    syncPreparation()
  }
  function update() {
    const rows = shown()
    const count = rows.filter(song => picked.has(Number(song.id))).length
    // Selection can also change from the cross-batch “已选” tab.
    for (const option of batchJump.options) {
      const n = Number(option.value)
      const label = '第 ' + n + ' 批（已选 ' + state.pickedInBatch(n) + ' 首）'
      if (option.textContent !== label) option.textContent = label
    }
    all.checked = count > 0 && count === rows.length
    all.indeterminate = count > 0 && count < rows.length
    all.disabled = !rows.length
    $('showBatch').textContent = '本批推荐 ' + state.batch.length
    $('showPicked').textContent = '已选 ' + state.size
    $('recTotal').textContent = '已选 ' + state.size + ' 首'
    changed()
  }
  function showBalance(counts) {
    $('balanceStats').hidden = !counts?.total
    if (!counts?.total) return
    const { total, old, recent, hot, low, unknownYear, unknownHeat } = counts
    const goals = state.balancePreferences
    $('batchTargets').textContent = '本批目标 · ' + axes.map(axis => goals[axis.key] == null
      ? axis.name + '自动' : ratioLabels(axis, goals[axis.key]).join(' / ')).join(' · ')
    $('balanceYears').textContent = unknownYear === total ? '发行年未知' : '老歌 ' + old + ' · 新歌 ' + recent
    $('balanceHeat').textContent = unknownHeat === total ? '热度未知' : '热门 ' + hot + ' · 低热度 ' + low
    $('balanceMissing').textContent = unknownYear || unknownHeat
      ? '本批发行年未知 ' + unknownYear + ' 首，热度未知 ' + unknownHeat + ' 首。' : ''
  }
  function reason(song, balanced) {
    const parts = []
    if ((balanced || state.profile === 'nostalgia') && song.releaseYear) parts.push(song.releaseYear + ' 年')
    if ((balanced || ['deep', 'gems'].includes(state.profile)) && song.popularity > 0) parts.push('热度 ' + song.popularity)
    parts.push(song.reason)
    return escape(parts.join(' · '))
  }
  function render() {
    cache.selectedOnly = selectedOnly
    const rows = shown()
    if (!selectedOnly) state.markDisplayed()
    updateCoverage()
    // Use the batch being viewed, even while preparing different settings.
    const balance = selectedOnly ? null : state.balanceSummary
    showBalance(balance)
    $('showBatch').setAttribute('aria-pressed', !selectedOnly)
    $('showPicked').setAttribute('aria-pressed', selectedOnly)
    syncNavigation()
    $('recAllText').textContent = selectedOnly ? '全部已选' : '全选本批'
    list.innerHTML = rows.map((song, index) => `
      <li class="rec-row"><label>
        <input type="checkbox" data-row="${index}" ${picked.has(Number(song.id)) ? 'checked' : ''} />
        ${cover(song.cover, 96)}
        <span class="caption">
          <strong>${escape(song.name)}</strong>
          <span class="muted">${escape(song.artist || '未知歌手')} · ${escape(song.album || '未知专辑')}</span>
          <span class="rec-reason">${reason(song, balance)}</span>
        </span>
        ${song.newArtist ? '<span class="badge">歌单外歌手</span>' : ''}
      </label>${selectedOnly ? '' : '<button class="subtle rec-hide" data-hide="' + index +
        '" aria-label="听过了，排除《' + escape(song.name) + '》或其歌手">听过了</button>'}</li>`).join('')
    if (!rows.length) {
      const li = document.createElement('li')
      li.append(empty(selectedOnly ? '还没有勾选歌曲。' : state.hasForward
        ? '本批歌曲已被手动排除，可清除手动排除或查看下一批。' : state.canExplore
        ? '暂无符合条件的歌曲，点「换一批」继续找歌。'
        : '没有更多符合条件的歌曲。可调整筛选条件或换一张歌单。'))
      list.append(li)
    }
    $('recFoot').textContent = selectedOnly ? '已选会跨批保留。取消勾选可移除歌曲。'
      : '第 ' + state.number + ' 批共 ' + rows.length + ' 首，其中 ' + rows.filter(s => s.newArtist).length +
        ' 首来自原歌单未出现的歌手。' + (!state.hasForward && rows.length < prefs.limit && state.canExplore ? '点「换一批」可继续查找。' : '')
    update()
  }
  function canSwitch() {
    return state.batch.length > 0 || state.canExplore || state.settingsPending
  }
  function queueSettings() {
    state.queueSettings(readPreferences(ratios), filters.exclusions())
    edited?.()
    showPolicy()
    notice.textContent = ''
    syncNavigation()
    schedulePreparation()
  }
  function revisit(number) {
    if (signal.aborted || refill || selectedOnly || !state.goToBatch(number)) return
    // Review does not consume, restart, or pause the outstanding prefetch.
    notice.textContent = ''
    showPolicy()
    render()
    edited?.()
    $('recBulk').scrollIntoView({ block: 'start' })
  }
  function firstBatch() {
    selectedOnly = false
    state.refresh(true)
    showPolicy()
    notice.textContent = '已重排首批，保留所有勾选。'
    render()
    edited?.()
    schedulePreparation()
  }
  const hiddenSongs = new Set()
  const hiddenArtists = new Set()
  const controls = [...$('recFilters').querySelectorAll('[data-exclude]')]
  const status = $('recCoverage')
  function lockControls() {
    const busy = state.filtering || !!refill
    ratios.lock(busy)
    syncNavigation()
    for (const control of [...controls, range, limit, $('recProfile'), ...switches.map($),
      $('firstBatch'), $('clearManual'), $('evaluate'), $('showPicked'), $('showBatch')]) control.disabled = busy
    $('stopBatch').hidden = !refill
    for (const button of list.querySelectorAll('[data-hide]')) button.disabled = busy
    list.setAttribute('aria-busy', String(busy))
    changed()
  }
  function updateControls(note = '') {
    const counts = []
    let partial = false
    for (const control of controls) {
      const key = control.dataset.exclude
      if (!state.filtering) control.checked = filters.active(key)
      const coverage = filters.coverage(key)
      if (coverage) {
        counts.push(labels[key] + ' ' + coverage.count)
        partial ||= coverage.partial
      }
    }
    status.textContent = [
      counts.length ? '已查到 ' + counts.join(' · ') + '。' : '',
      partial ? '部分记录未返回，只能排除已查到的内容。' : '',
      note,
    ].join('')
    lockControls()
  }
  signal.addEventListener('abort', () => {
    clearTimeout(startTimer)
    background?.abort()
    refill?.abort()
    state.discardPreparation()
    if (manualDialog && !manualDialog.aborted) closeDialog()
    hiddenSongs.clear()
    hiddenArtists.clear()
    filters.clear()
    state.filtering = false
    state.setExclusions(undefined)
    // Keep the same playlist's progress, but require an explicit new start
    // before prefetching or enabling the preview on a return visit.
    cache.savedDiscovery = state
    delete cache.discovery
  }, { once: true })
  for (const control of controls) {
    control.onchange = async () => {
      if (signal.aborted || state.filtering || refill) return
      notice.textContent = ''
      const key = control.dataset.exclude
      const requested = control.checked
      if (requested === filters.active(key)) return
      state.filtering = true
      updateControls('正在更新' + labels[key] + '…')
      let note = ''
      try {
        await filters.change(key, requested, { api, signal })
        if (signal.aborted) return
        queueSettings()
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
  function applyManual(message) {
    state.setManual(hiddenSongs, hiddenArtists)
    $('recManual').hidden = !(hiddenSongs.size || hiddenArtists.size)
    $('manualCount').textContent = '手动排除 ' + hiddenSongs.size + ' 首歌、' + hiddenArtists.size + ' 位歌手'
    updateControls()
    render()
    schedulePreparation()
    notice.textContent = message
    toast(message)
  }
  $('clearManual').onclick = () => {
    hiddenSongs.clear()
    hiddenArtists.clear()
    applyManual('已清除手动排除。')
  }
  list.onclick = e => {
    const button = e.target.closest('[data-hide]')
    if (!button || selectedOnly || state.filtering || refill || signal.aborted) return
    const song = state.batch[Number(button.dataset.hide)]
    if (!song) return
    const artists = (song.artists || []).filter(a => Number.isSafeInteger(Number(a.id)) && Number(a.id) > 0)
    manualDialog = dialog('听过了', `
      <p>仅在本次推荐中排除，不修改网易云。已选歌曲会保留，如需移除，请在「已选」中取消勾选。</p>
      <div id="recHideChoices">
        <button class="secondary" data-choice="song">排除歌曲《${escape(song.name)}》</button>
        ${artists.map((artist, i) => '<button class="secondary" data-choice="' + i +
          '">排除歌手 · ' + escape(artist.name) + '</button>').join('')}
      </div>`, [['取消']])
    $('recHideChoices').onclick = event => {
      const choice = event.target.closest('[data-choice]')?.dataset.choice
      if (choice == null || signal.aborted || manualDialog.aborted) return
      closeDialog()
      if (choice === 'song') hiddenSongs.add(Number(song.id))
      else hiddenArtists.add(Number(artists[Number(choice)].id))
      applyManual(choice === 'song' ? '已排除这首歌。' : '已排除这位歌手的作品。')
    }
  }
  list.onchange = e => {
    const song = shown()[Number(e.target.dataset.row)]
    if (!song) return
    state.toggle(song, e.target.checked)
    if (selectedOnly) render()
    else update()
    edited?.()
  }
  all.onchange = () => {
    for (const song of shown()) state.toggle(song, all.checked)
    render()
    edited?.()
  }
  $('showBatch').onclick = () => { selectedOnly = false; notice.textContent = ''; render(); edited?.() }
  $('showPicked').onclick = () => { selectedOnly = true; notice.textContent = ''; render(); edited?.() }
  $('stopBatch').onclick = () => refill?.abort()
  $('prevBatch').onclick = () => revisit(state.number - 1)
  batchJump.onchange = () => {
    if (!batchJump.disabled) revisit(Number(batchJump.value))
    batchJump.value = String(state.number)
  }
  $('latestBatch').onclick = () => revisit(state.latestNumber)
  nextButton.onclick = async () => {
    if (refill || state.filtering || signal.aborted || selectedOnly) return
    if (state.hasForward) return revisit(state.number + 1)
    clearTimeout(startTimer)
    const ready = state.preparedCount !== null
    let advanced = false
    paused = false
    prefetchBox.hidden = true
    preparationText = prefetchStatus.textContent = nextButton.title = ''
    refill = new AbortController()
    try {
      const pending = state.nextBatch({ api, signal: refill.signal, onProgress({ stage, label, done, total }) {
        if (signal.aborted) return
        scan.hidden = stage !== 'coverage'
        if (!scan.hidden) {
          scan.max = total
          scan.value = done
          updateCoverage()
          notice.textContent = label + ' · ' + done + ' / ' + total + ' 首原曲'
        } else notice.textContent = '正在补充推荐 · ' + label + '…'
      } })
      if (!ready) lockControls()
      const { changed, failed } = await pending
      if (signal.aborted) return
      advanced = changed
      const message = changed ? '第 ' + state.number + ' 批 · ' + state.batch.length +
        ' 首新推荐 · 参考 ' + state.sourceCount + ' 首原曲。'
        : state.canExplore ? '这次没找到符合条件的新歌，可再换一批。'
        : '符合条件的推荐已看完。可回看之前的批次或调整筛选。'
      notice.textContent = message + (failed ? '部分来源暂不可用。' : '')
      if (changed) {
        showPolicy()
        render()
        edited?.()
        $('recBulk').scrollIntoView({ block: 'start' })
      }
    } catch (error) {
      if (signal.aborted) return
      if (error.status === 401 || error.status === 409) return expired(error)
      paused = true
      notice.textContent = refill.signal.aborted ? '已取消查找，保留当前歌曲。'
        : error.status === 429 ? '请求过于频繁，保留当前歌曲，请稍等一分钟再试。'
        : '暂时无法补充推荐，保留当前歌曲，请稍后重试。'
      if (state.needsScan) notice.textContent += '已查 ' + data.seedCount + ' / ' + data.originals.length +
        ' 首，点「换一批」续查。'
    } finally {
      refill = null
      if (!signal.aborted) {
        scan.hidden = true
        if (paused) showPreparation('预查已暂停')
        else if (advanced) schedulePreparation()
        updateCoverage()
        lockControls()
      }
    }
  }
  $('firstBatch').onclick = firstBatch
  ratios.onchange = queueSettings
  for (const control of [range, limit, $('recProfile'), ...switches.map($)])
    control.onchange = queueSettings
  showPolicy()
  render()
  schedulePreparation()
}
