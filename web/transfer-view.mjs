import { $, api, dialog, download, escape, closeDialog, playlistLink, toast } from './ui.mjs'
import { encodeResume, readResume, inspectPlan, appendMissing } from './resume.mjs'

export const checkpoint = `<label class="checkpoint"><input id="checkpoint" type="checkbox" autocomplete="off">
  <span>下载续写文件<small>添加歌曲前保存目标和计划歌曲编号。重新登录后可核对补缺，仅供本人使用。</small></span></label>`

export async function saveResume(user, id, songIds, signal) {
  const text = await encodeResume({user, id, songIds})
  if (signal.aborted) throw signal.reason
  download(text, 'shiyin-resume.json')
}

// Bound read/write waits, but never repeat a write after a timeout.
export async function transferApi(method, body, signal) {
  if (signal.aborted) throw signal.reason
  const controller = new AbortController()
  const stop = () => controller.abort()
  signal.addEventListener('abort', stop, {once: true})
  const timeout = setTimeout(stop, 40000)
  try {
    return await api(method, body, controller.signal)
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', stop)
  }
}

export function chooseTarget(options, result, back) {
  const targets = options.playlists.filter(p => p.owned && p.appendable)
  if (!targets.length) {
    return dialog('暂无可追加的歌单',
      '<p>只能选择本人创建的普通歌单。红心、收藏或归属无法核实的歌单不可用。可以刷新歌单列表再试。</p>',
      [['返回预览', back]])
  }
  const signal = dialog('追加到已有歌单', `
    <p>只向本人创建的普通歌单补入缺少的曲目。不会更改名称、可见范围或删除歌曲。</p>
    <label class="target-field">选择目标歌单
      <input type="search" id="targetQuery" autocomplete="off" placeholder="搜索我的歌单">
      <select id="appendTarget" aria-label="目标歌单" size="6"></select>
    </label>
    <p class="muted" id="targetHint" role="status"></p>`,
    [['返回预览', back], ['核对曲目', () => {
      const id = Number($('appendTarget').value)
      if (signal.aborted || !targets.some(p => Number(p.id) === id)) return
      verifyTarget(options, {id, songIds: result.songs.map(s => Number(s.id)), songs: result.songs},
        () => chooseTarget(options, result, back))
    }, 'primary']])
  const list = $('appendTarget')
  const next = $('actions').lastElementChild
  function render() {
    const query = $('targetQuery').value.trim().toLowerCase()
    const rows = targets.filter(p => p.name.toLowerCase().includes(query))
    list.innerHTML = rows.map(p => '<option value="' + Number(p.id) + '">' + escape(p.name) +
      ' · ' + Number(p.count) + ' 首 · ' + Number(p.id) + '</option>').join('')
    list.selectedIndex = -1
    next.disabled = true
    $('targetHint').textContent = rows.length ? '请选中一张，再核对实际曲目。' : '没有匹配的歌单'
  }
  list.onchange = () => { next.disabled = !Number(list.value) }
  $('targetQuery').oninput = render
  render()
}

export async function importResume(options, file) {
  const signal = dialog('读取续写文件', '<p>正在本机检查格式与当前账号…</p>', [['取消']])
  try {
    const request = await readResume({user: options.user, file})
    if (signal.aborted) return
    dialog('核对续写文件',
      '<p>文件计划向歌单 ' + request.id + ' 写入 ' + request.songIds.length +
        ' 首。请仅使用本人保存的可信文件。下一步只读取当前目标，核对后仍需你确认。</p>',
      [['取消'], ['核对曲目', () => verifyTarget(options, request), 'primary']])
  } catch (error) {
    if (!signal.aborted) dialog('无法导入续写文件', '<p>' + escape(error.message) + '</p>', [['知道了']])
  }
}

export function resumeRecord(options, record) {
  return verifyTarget(options, {id: record.newPlaylistId, songIds: record.songIds, record})
}

export async function verifyTarget(options, request, back = closeDialog) {
  const signal = dialog('核对目标歌单', '<p>正在读取目标歌单，核实归属和当前曲目…</p>', [['取消']])
  let plan
  try {
    plan = await inspectPlan({api: transferApi, signal, id: request.id, songIds: request.songIds})
  } catch (error) {
    if (signal.aborted) return
    if ([401,409].includes(error.status)) return options.expired(error)
    return dialog('未能核对歌单', '<p>' + escape(error.message) + ' 尚未写入。</p>',
      [['返回', back], ['重新核对', () => verifyTarget(options, request, back), 'primary']])
  }
  if (signal.aborted) return
  const {target, missing, existing} = plan
  const name = escape(target.name)
  const visibility = target.private === true ? '仅自己可见' : target.private === false ? '公开' : '可见范围未知，请先到网易云核实'
  const direct = options.source && (options.source.fusion?.sources || [options.source]).some(s => Number(s.id) === target.id)
  const info = `<p>目标歌单 <strong>「${name}」</strong> · ${target.id}</p>
    <p class="notice">${visibility} · 当前 ${target.count} 首。${direct ? '这也是来源歌单，确认后会修改原歌单。' : ''}</p>
    <div class="numbers"><div><b>${plan.songIds.length}</b>计划曲目</div><div><b>${existing}</b>已在歌单</div>
    <div><b>${missing.length}</b>待追加</div></div>`
  if (!missing.length) {
    if (request.record) options.save({...request.record, written: plan.songIds.length, verified: true, verifiedCount: target.count, time: Date.now()}, request.record)
    return dialog('全部曲目已在目标中', info + '<p>无需补写，没有发送写入请求。</p>', [['完成']])
  }
  const lookup = new Map(request.songs?.map(song => [Number(song.id), song]))
  const preview = dialog('确认追加到已有歌单', info + `
    <p>将修改上面的歌单，保留已有歌曲和可见范围。请核对歌单编号与待追加曲目。</p>
    <details class="resume-more"><summary>待追加的 ${missing.length} 首${request.songs ? '' : '（歌曲 ID）'}</summary>
      <ol id="pendingIds"></ol><button class="subtle" id="moreIds">显示更多</button></details>
    ${checkpoint}`,
    [['返回', back], ['确认追加 ' + missing.length + ' 首', () => {
      if (!preview.aborted) append(options, plan, request.record, $('checkpoint').checked)
    }, 'primary']], {wide: true})
  let offset = 0
  function next() {
    const portion = missing.slice(offset, offset + 80)
    $('pendingIds').insertAdjacentHTML('beforeend', portion.map(id => {
      const s = lookup.get(id)
      return '<li>' + (s ? escape(s.name) + ' · ' + escape(s.artist) + ' · ' : '') + id + '</li>'
    }).join(''))
    offset += portion.length
    $('moreIds').hidden = offset === missing.length
  }
  $('moreIds').onclick = next
  next()
}

async function append(options, plan, previous, backup) {
  const {target, missing} = plan
  const signal = dialog('正在追加歌曲',
    '<div class="progress"><strong>' + escape(target.name) + '</strong><progress id="transferBar"></progress>' +
      '<p role="status" id="transferStatus">正在核对…</p><p class="muted">请勿刷新或关闭页面。</p></div>', [], {busy:true})
  const record = {
    name: target.name, newPlaylistId: target.id, initialCount: target.count, append: true, privacy: target.private ? 10 : 0,
    songIds: missing, totalSongs: missing.length,
    cover: options.playlists?.find(p => Number(p.id) === target.id)?.cover,
    sourcePlaylistId: options.source?.id ?? target.id,
  }
  let failure
  try {
    if (backup) await saveResume(options.user, target.id, missing, signal)
    const result = await appendMissing({api: transferApi, plan, signal, onProgress({done, total}) {
      if (signal.aborted) return
      $('transferBar').value = done / total
      $('transferStatus').textContent = '已核实 ' + done + ' / ' + total + ' 首'
    }})
    record.added = result.added
    record.written = missing.length
  } catch (error) {
    failure = error
    record.added = error.added || 0
    record.written = error.written || 0
  }
  if (signal.aborted) return
  if ([401,409].includes(failure?.status)) return options.expired(failure, true)
  record.time = Date.now()
  options.save(record, previous)
  const prompt = failure
    ? escape(failure.message) + ' 已确认 ' + record.written + ' / ' + missing.length + ' 首。请先核对再补缺。'
    : '已向「' + escape(target.name) + '」追加 ' + record.added + ' 首，另跳过 ' +
      (plan.existing + missing.length - record.added) + ' 首已有歌曲。'
  const outcome = dialog(failure ? '追加未完成' : '追加完成',
    '<div class="outcome"><p>' + prompt + '</p>' + playlistLink(target.id) + '</div>',
    failure ? [['关闭'], ['下载续写文件', () => saveResume(options.user, target.id, missing, outcome).catch(() => toast('未能保存续写文件。'))],
      ['核对续写', () => resumeRecord(options, record), 'primary']] : [['完成', closeDialog, 'primary']])
}
