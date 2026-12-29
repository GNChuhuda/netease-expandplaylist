import { analyze, publish } from './expand.mjs'
import { loadFusion } from './fusion-view.mjs'
import { checkpoint, chooseTarget, resumeRecord, saveResume, transferApi } from './transfer-view.mjs'
import { skippedAlbumsNote } from './picker.mjs'
import { icon } from './icons.mjs'
import {
  $,
  api,
  escape,
  cover,
  dialog,
  closeDialog,
  backupButtons,
  bindBackup,
  playlistLink,
} from './ui.mjs'

function progressDialog(writing) {
  return dialog(
    writing ? '正在创建歌单' : '正在分析歌单',
    `
    <div class="progress">
      ${icon('disc')}
      <strong id="current"></strong>
      <progress id="bar" max="100" value="0"></progress>
      <div id="step" role="status"></div>
      <p class="muted">${
        writing
          ? '请保持当前页面开启，避免写入中断。'
          : '仅在读取歌曲和专辑信息，可以随时取消。'
      }</p>
    </div>`,
    writing ? [] : [['取消分析']],
    { busy: writing },
  )
}

function progress({ stage, done, total, label, sourceIndex, sourceCount }) {
  const stages = {
    tracks: '读取原歌单',
    albums: '收集专辑歌曲',
    create: '创建新歌单',
    add: '添加歌曲',
  }
  $('current').textContent = label || stages[stage]
  $('step').textContent =
    stages[stage] + (stage === 'create' ? '' : '　' + done + ' / ' + total)
  const percent = (done / Math.max(total, 1)) * 100
  if (sourceCount) {
    $('step').textContent = '第 ' + (sourceIndex + 1) + ' / ' + sourceCount + ' 张 · ' + done + ' / ' + total + ' 首'
    $('bar').value = (100 * sourceIndex + percent) / sourceCount
    return
  }
  $('bar').value =
    stage === 'tracks'
      ? 0.1 * percent
      : stage === 'albums'
      ? 10 + 0.9 * percent
      : percent
}

function showTracks(result) {
  const filters = $('songFilters')
  const tracks = $('tracks')
  const more = $('more')
  let list, offset
  function next() {
    const batch = list.slice(offset, offset + 60)
    tracks.insertAdjacentHTML(
      'beforeend',
      batch
        .map(
          (song, idx) => `
      <li>${cover(song.cover, 96)}
        <div class="caption"><strong>${escape(song.name)}</strong>
        <span class="muted">${escape(song.artist || '未知歌手')} · ${escape(
            song.album || '未知专辑',
          )}</span></div>
        ${
          list === result.songs && offset + idx < result.originalCount
            ? ''
            : '<span class="badge">新增</span>'
        }
      </li>`,
        )
        .join(''),
    )
    offset += batch.length
    more.hidden = list.length <= offset
    more.textContent = '加载更多（' + offset + '/' + list.length + '）'
  }
  function render(added) {
    filters.firstElementChild.setAttribute('aria-pressed', !added)
    filters.lastElementChild.setAttribute('aria-pressed', added)
    list = added ? result.songs.slice(result.originalCount) : result.songs
    tracks.replaceChildren()
    offset = 0
    next()
  }
  more.onclick = next
  filters.firstElementChild.onclick = () => render(false)
  filters.lastElementChild.onclick = () => render(true)
  render(false)
}

export async function preview(options) {
  const { source, name, privacy, expired, cache } = options
  if (!cache.result) {
    const signal = progressDialog(false)
    try {
      const result = source.fusion
        ? await loadFusion({ source, api, signal, onProgress: progress })
        : await analyze({
          source,
          api,
          albumTypes: cache.albumTypes,
          albumCache: cache.albumCache,
          onProgress: progress,
          signal,
        })
      if (!signal.aborted) cache.result = result
    } catch (error) {
      if (signal.aborted) return
      if (error.status === 401 || error.status === 409) return expired(error)
      return dialog(
        '分析未完成',
        `<p>${escape(error.message)}</p><p class="muted">尚未创建新歌单。</p>`,
        [['返回'], ['重试', () => preview(options), 'primary']],
      )
    }
    if (signal.aborted) return
  }
  const result = cache.result
  if (result.fusion && !result.songs.length) {
    return dialog('没有可加入的歌曲',
      '<p>按当前融合方式未找到符合条件的歌曲。可以调整来源或切换融合方式。</p>' +
        (result.unavailableCount ? '<p>有 ' + result.unavailableCount + ' 首原曲无法读取。</p>' : ''),
      [['返回设置']])
  }
  const {
    songs,
    originalCount,
    addedCount,
    albums,
    missingCount,
    unavailableCount,
  } = result
  const record = {
    name,
    privacy,
    custom: options.custom,
    sourcePlaylistId: source.id,
    ...(source.fusion ? { sourcePlaylistIds: source.fusion.sources.map(p => p.id) } : {}),
    cover: source.cover,
    songIds: songs.map((s) => Number(s.id)),
    totalSongs: songs.length,
    newPlaylistId: null,
  }
  const action = ['确认创建', () => {
    if (!previewSignal.aborted) write(options, result, record, $('checkpoint').checked)
  }, 'primary']
  const previewSignal = dialog(
    options.recommended ? '推荐歌单预览' : result.fusion ? '融合歌单预览' : options.custom ? '自选歌单预览' : '扩展预览',
    `
    <div class="summary">
      ${cover(source.cover, 140)}
      <div class="caption"><strong>${escape(
        name,
      )}</strong><span class="muted">${
      privacy === 10 ? '仅自己可见' : '公开'
    } · 来自「${escape(source.name)}」</span></div>
    </div>
    <div class="numbers">
      ${result.fusion ? `<div><b>${source.fusion.sources.length}</b>来源歌单</div>
      <div><b>${albums.length}</b>关联专辑</div>
      <div><b>${songs.length}</b>融合后歌曲</div>` : `
      <div><b>${originalCount}</b>原有歌曲</div><div><b>${
      albums.length
    }</b>关联专辑</div>
      <div><b>+${addedCount}</b>新增歌曲</div><div><b>${
      songs.length
    }</b>${options.custom ? '已选歌曲' : '扩展后'}</div>`}
    </div>
    ${source.fusion ? `<details class="album-skipped"><summary>查看来源歌单</summary>
      <ol>${source.fusion.sources.map(s => '<li>' + escape(s.name) + '</li>').join('')}</ol></details>` : ''}
    ${
      unavailableCount
        ? `<p class="notice">${unavailableCount} 首原曲无法读取，已跳过。</p>`
        : ''
    }
    ${
      result.unavailableAlbums
        ? `<p class="notice">${result.unavailableAlbums} 张专辑已下架或没有可读曲目，已保留对应原曲。</p>`
        : ''
    }
    ${
      missingCount
        ? `<p class="notice">${missingCount} 首歌曲没有关联专辑，已保留原曲。</p>`
        : ''
    }
    ${
      !addedCount && !options.custom && !result.fusion
        ? '<p class="notice">没有找到新歌曲，扩展后仅包含原曲。</p>'
        : ''
    }
    ${result.skippedBackingCount ? `<p class="notice">已跳过 ${result.skippedBackingCount} 首伴奏，仅过滤新增曲目。</p>` : ''}
    ${skippedAlbumsNote(result, options.custom ? '继续选歌' : '返回设置')}
    ${checkpoint}
    <div class="tabs" id="songFilters" ${result.fusion ? 'hidden' : ''}>
      <button>全部歌曲</button><button ${
        addedCount ? '' : 'disabled'
      }>仅看新增</button>
    </div>
    <ul id="tracks"></ul><button class="subtle" id="more"></button>`,
    [[options.custom ? '继续选歌' : '返回设置'],
      ['追加到已有歌单', () => chooseTarget(options, result, () => preview({...options, cache:{result}}))], action],
    { wide: true },
  )
  $('actions').children[1].id = 'appendChoice'
  showTracks(result)
}

async function write(options, result, record, backup) {
  const { name, privacy, expired, save } = options
  const signal = progressDialog(true)
  let failure
  try {
    record.newPlaylistId = await publish({
      result,
      name,
      privacy,
      api: async (method, body) => {
        if (backup && method === 'add') {
          await saveResume(options.user, body.id, record.songIds, signal)
          backup = false
        }
        return transferApi(method, body, signal)
      },
      onProgress: step => { if (!signal.aborted) progress(step) },
    })
    record.written = record.totalSongs
  } catch (error) {
    failure = error
    record.newPlaylistId = error.newPlaylistId || null
    record.written = error.written || 0
  }
  if (signal.aborted) return
  if (failure?.status === 401 || failure?.status === 409)
    return expired(failure, true)
  record.time = Date.now()
  if (record.newPlaylistId) save(record)
  const status = !failure
    ? '歌单已创建'
    : record.newPlaylistId
    ? '歌单已创建，写入未完成'
    : '未能确认创建结果'
  const detail = !failure
    ? `已向「${escape(name)}」添加 ${record.totalSongs} 首歌曲。`
    : `${escape(failure.message)}<br>${
        record.newPlaylistId
          ? '已确认添加 ' +
            record.written +
            ' / ' +
            record.totalSongs +
            ' 首歌曲。'
          : ''
      }请先在网易云音乐中核实结果，避免重复创建。`
  const outcome = dialog(
    status,
    `
    <div class="outcome">
      ${icon(failure ? 'alert' : 'check')}
      <p>${detail}</p>
      ${playlistLink(record.newPlaylistId)}
      <p class="muted">${
        failure ? '下载计划写入的全部歌曲 ID' : '下载歌曲 ID 备份'
      }</p>
      ${backupButtons()}
    </div>`,
    failure && record.newPlaylistId
      ? [['关闭'], ['下载续写文件', () => saveResume(options.user, record.newPlaylistId, record.songIds, outcome)
        .catch(() => { if (!outcome.aborted) $('content').querySelector('.muted').textContent = '下载失败，请在扩展记录中重新下载。' })],
        ['核对续写', () => resumeRecord(options, record), 'primary']]
      : [['完成', closeDialog, 'primary']],
  )
  bindBackup($('content'), record)
}
