import { ALBUM_TYPES, analyze, publish } from './expand.mjs'
import { demoApi } from './demo.mjs'
import { saveLibrary } from './pages.mjs'
import { icon } from './icons.mjs'
import {
  $,
  api,
  local,
  download,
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
          ? '请保持此页面及本地服务开启，避免写入中断。'
          : '仅在读取歌曲和专辑信息，可以随时取消。'
      }</p>
    </div>`,
    writing ? [] : [['取消分析']],
    { busy: writing },
  )
}

function progress({ stage, done, total, label }) {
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

function skippedAlbumsNote({ skippedAlbums }) {
  if (!skippedAlbums?.length) return ''
  return `<details class="album-skipped">
    <summary>已跳过 ${skippedAlbums.length} 张专辑的扩展</summary>
    <p>已保留原曲。点「返回设置」，在「额外扩展」勾选对应类型即可。</p>
    <ul>${skippedAlbums.map(album => `<li>${escape(album.name || '未知专辑')} · ${escape(
      album.types.map(type => ALBUM_TYPES[type]).join('、'))}</li>`).join('')}</ul>
  </details>`
}

export async function preview(options) {
  const { source, name, privacy, demo, login, expired, cache, albumTypes = [] } = options
  const key = albumTypes.join(',')
  if (!cache.result || cache.albumKey !== key) {
    const signal = progressDialog(false)
    try {
      const result = await analyze({
        source,
        albumTypes,
        albumCache: cache.albumCache,
        api: options.library?.api || (demo ? demoApi : api),
        onProgress: progress,
        signal,
        delay: options.library ? 0 : demo ? 38 : 300,
      })
      if (signal.aborted) return
      cache.result = result
      cache.albumKey = key
    } catch (error) {
      if (signal.aborted) return
      if (error.status === 401) {
        expired()
        return dialog(
          '需要重新登录',
          '<p>登录已失效，重新扫码后再选择歌单。</p>',
          [['返回'], ['扫码登录', login, 'primary']],
        )
      }
      return dialog(
        '分析未完成',
        `<p>${escape(error.message)}</p><p class="muted">尚未创建新歌单。</p>`,
        [['返回'], ['重试', () => preview(options), 'primary']],
      )
    }
  }
  const result = cache.result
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
    sourcePlaylistId: source.id,
    cover: source.cover,
    songIds: songs.map((s) => Number(s.id)),
    totalSongs: songs.length,
    newPlaylistId: null,
  }
  const format = options.format
  const exportLibrary = () => saveLibrary(source, result, name, cache.albumCache)
  function exportFile() {
    if (format === 'txt') {
      const safe = name.replace(/[\\/:*?"<>|]/g, '_')
      download(
        record.songIds.join('\n'),
        safe + '.txt',
        'text/plain;charset=utf-8',
      )
    } else {
      exportLibrary()
    }
  }
  const action = !local
    ? [icon('download') + '导出 ' + format.toUpperCase(), exportFile, 'primary']
    : demo
    ? [icon('qr') + '扫码登录', login, 'primary']
    : ['确认创建', () => write(options, result, record), 'primary']
  dialog(
    '扩展预览',
    `
    <div class="summary">
      ${cover(source.cover, 140)}
      <div class="caption"><strong>${escape(
        name,
      )}</strong><span class="muted">${
      !local ? '浏览器内处理' : privacy === 10 ? '仅自己可见' : '公开'
    } · 来自「${escape(source.name)}」</span></div>
    </div>
    <div class="numbers">
      <div><b>${originalCount}</b>原有歌曲</div><div><b>${
      albums.length
    }</b>关联专辑</div>
      <div><b>+${addedCount}</b>新增歌曲</div><div><b>${
      songs.length
    }</b>扩展后</div>
    </div>
    ${
      !local
        ? '<p class="notice">' +
          (options.library
            ? '仅依据导入曲库内的专辑信息进行扩展。'
            : '当前使用示例数据。可通过「导入曲库」处理自己的歌单。') +
          '</p>'
        : demo
        ? '<p class="notice">示例模式仅供体验。扫码登录后可扩展自己的网易云歌单。</p>'
        : ''
    }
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
      !addedCount
        ? '<p class="notice">没有找到新歌曲，扩展后仅包含原曲。</p>'
        : ''
    }
    ${result.skippedBackingCount ? `<p class="notice">已跳过 ${result.skippedBackingCount} 首伴奏，仅过滤新增曲目。</p>` : ''}
    ${skippedAlbumsNote(result)}
    ${result.skippedAlbums?.length && (local ? !demo : format === 'json')
      ? '<p class="muted">JSON 曲库会保留跳过专辑的候选曲目，方便重新选择。扩展歌单只含本次预览中的歌曲。</p>'
      : ''}
    <div class="tabs" id="songFilters">
      <button>全部歌曲</button><button ${
        addedCount ? '' : 'disabled'
      }>仅看新增</button>
    </div>
    <ul id="tracks"></ul><button class="subtle" id="more"></button>`,
    [
      ['返回设置'],
      ...(!local || demo
        ? []
        : [['导出曲库', exportLibrary, 'subtle']]),
      action,
    ],
    { wide: true },
  )
  showTracks(result)
}

async function write(options, result, record) {
  const { name, privacy, expired, save } = options
  progressDialog(true)
  let failure
  try {
    record.newPlaylistId = await publish({
      result,
      name,
      privacy,
      api,
      onProgress: progress,
    })
    record.written = record.totalSongs
  } catch (error) {
    failure = error
    record.newPlaylistId = error.newPlaylistId || null
    record.written = error.written || 0
  }
  record.time = Date.now()
  const saved = record.newPlaylistId ? save(record) : false
  if (failure?.status === 401) expired()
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
  dialog(
    status,
    `
    <div class="outcome">
      ${icon(failure ? 'alert' : 'check')}
      <p>${detail}</p>
      ${playlistLink(record.newPlaylistId)}
      ${
        record.newPlaylistId && !saved
          ? '<p class="notice">未能保存本地记录，请立即下载备份。</p>'
          : ''
      }
      <p class="muted">${
        failure ? '下载计划写入的全部歌曲 ID' : '下载歌曲 ID 备份'
      }</p>
      ${backupButtons()}
    </div>`,
    [['完成', closeDialog, 'primary']],
  )
  bindBackup($('content'), record)
}
