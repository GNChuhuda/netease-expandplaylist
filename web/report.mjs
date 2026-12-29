import { $, api, download, empty, escape } from './ui.mjs'
import { icon } from './icons.mjs'
import { readOriginals, throwIfAborted, wait } from './expand.mjs'
import { summarizeBalance } from './balance.mjs'

const valid = value => Number.isSafeInteger(Number(value)) && Number(value) > 0
const ordered = map => [...map.values()].sort((a, b) => b.count - a.count)
const items = map => [...map].map(([label, count]) => ({ label, count }))
const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1)
const ratio = (count, total) => total ? Math.round(100 * count / total) + '%' : '—'
const titleScripts = [
  ['汉字', /\p{Script=Han}/u], ['拉丁字母', /\p{Script=Latin}/u],
  ['假名', /[\p{Script=Hiragana}\p{Script=Katakana}]/u], ['谚文', /\p{Script=Hangul}/u],
  ['西里尔字母', /\p{Script=Cyrillic}/u],
]

// Script is observable in a title. Language, lyrics and listening history are not.
function scriptOf(title) {
  if (!title || title === '未知歌曲') return '未知'
  const text = title.normalize('NFKC')
  const matches = titleScripts.filter(([, pattern]) => pattern.test(text))
  if (matches.length > 1) return '混合文字'
  return matches[0]?.[0] || (/\p{Letter}/u.test(text) ? '其他文字' : '数字或符号')
}

export function analyzePlaylist({ originals, unavailableCount = 0 }) {
  const years = new Map()
  const scripts = new Map()
  const albums = new Map()
  const artists = new Map()
  let missingArtists = 0
  let missingAlbums = 0
  const currentYear = new Date(Date.now() + 8 * 3600000).getUTCFullYear()
  for (const song of originals) {
    const year = song.releaseYear
    if (Number.isInteger(year) && year >= 1900 && year <= currentYear)
      bump(years, year - year % 10)
    bump(scripts, scriptOf(song.name))
    const credits = new Set()
    for (const item of song.artists || []) {
      const id = Number(item?.id)
      if (!valid(id) || credits.has(id)) continue
      credits.add(id)
      if (!artists.has(id)) artists.set(id, { label: item.name || '未署名歌手', count: 0 })
      artists.get(id).count++
    }
    if (!credits.size || song.creditsIncomplete) missingArtists++
    if (!valid(song.albumId)) { missingAlbums++; continue }
    const id = Number(song.albumId)
    if (!albums.has(id)) albums.set(id, {
      id, label: song.album || '未命名专辑', ids: new Set(), count: 0,
    })
    const album = albums.get(id)
    album.ids.add(Number(song.id))
    album.count = album.ids.size
  }
  const { total, low, hot, unknownHeat, unknownYear } = summarizeBalance(originals)
  const decades = items(years).sort((a, b) => a.label - b.label)
    .map(item => ({ ...item, label: item.label + ' 年代' }))
  if (unknownYear) decades.push({ label: '未知', count: unknownYear })
  const heat = [
    { label: '热门', count: hot }, { label: '中等', count: total - low - hot - unknownHeat },
    { label: '低热度', count: low }, { label: '未知', count: unknownHeat },
  ]
  return {
    total, unavailableCount, decades, heat, missingArtists, missingAlbums,
    scripts: items(scripts).sort((a, b) => b.count - a.count),
    artists: ordered(artists), albums: ordered(albums),
  }
}

async function request(method, body, signal) {
  throwIfAborted(signal)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, 25000)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await api(method, body, controller.signal)
  } catch (error) {
    throwIfAborted(signal)
    if (controller.signal.aborted) throw new Error('读取超时，请稍后重试。')
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

// A missing public source is unknown. Stop, rather than burning through the
// rest of a large queue, on authentication, throttling and network failures.
async function optional(method, body, signal) {
  try {
    return await request(method, body, signal)
  } catch (error) {
    if (error.status === 404 || error.status === 502) return null
    throw error
  }
}

function compareAlbum(album, songs) {
  if (!Array.isArray(songs) || !songs.length) return null
  const ids = new Set()
  for (const song of songs) {
    if (!valid(song?.id) || (song.albumId != null && Number(song.albumId) !== album.id)) return null
    ids.add(Number(song.id))
  }
  let matched = 0
  for (const id of album.ids) if (ids.has(id)) matched++
  if (!matched) return null
  return { label: album.label, matched, total: ids.size, unmatched: album.ids.size - matched }
}

async function inspectAlbums(albums, { signal, delay, progress }) {
  const rows = []
  for (const [i, album] of albums.entries()) {
    if (i) await wait(delay, signal)
    progress('正在核对专辑', i, albums.length)
    const response = await optional('album', { id: album.id }, signal)
    throwIfAborted(signal)
    const row = compareAlbum(album, response?.songs)
    if (row) rows.push(row)
  }
  const complete = rows.filter(r => !r.unmatched && r.matched === r.total).length
  const partial = rows.filter(r => r.matched < r.total).length
  return { rows, complete, partial, unknown: albums.length - complete - partial }
}

async function referenceStyles(originals, sourceId, { signal, delay, progress }) {
  // Sample across the whole list and consult at most twelve distinct public
  // playlists. Only style counts stay in the report. No account scopes.
  const samples = Math.min(originals.length, 6)
  const lists = new Set()
  const styles = new Map()
  let failed = 0
  let tagged = 0
  for (let i = 0; i < samples; i++) {
    if (i) await wait(delay, signal)
    progress('查找相关公开歌单', i, samples)
    const id = Number(originals[Math.floor((i + 0.5) * originals.length / samples)].id)
    const result = await optional('related', { id }, signal)
    throwIfAborted(signal)
    if (!Array.isArray(result?.playlists)) { failed++; continue }
    let added = 0
    for (const playlist of result.playlists) {
      const key = Number(playlist?.id)
      if (!valid(key) || key === Number(sourceId) || lists.has(key)) continue
      lists.add(key)
      if (++added === 2) break
    }
  }
  let done = 0
  for (const id of lists) {
    await wait(delay, signal)
    progress('读取公开歌单标签', done++, lists.size)
    const page = await optional('tracks', { id, publicOnly: true, offset: 0, limit: 1 }, signal)
    throwIfAborted(signal)
    if (!Array.isArray(page?.songs)) { failed++; continue }
    const tags = new Set(Array.isArray(page.styleTags) ? page.styleTags : [])
    if (tags.size) tagged++
    for (const tag of tags) bump(styles, tag)
  }
  return { samples, lists: lists.size, failed, tagged, tags: items(styles).sort((a,b) => b.count - a.count) }
}

const colors = ['#e24b42', '#eea248', '#16857f', '#b9becb']

function bars(rows, total, unit = '首') {
  const max = Math.max(1, ...rows.map(row => row.count))
  return `<ul class="report-bars">${rows.map(({ label, count }) => `
    <li><span>${escape(label)}</span>
      <svg aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none">
        <rect width="100" height="8" fill="#f0f1f5"/>
        <rect width="${100 * count / max}" height="8" fill="currentColor"/>
      </svg>
      <span>${count} ${unit} · ${ratio(count, total)}</span>
    </li>`).join('')}</ul>`
}

function heatChart(rows, total) {
  let offset = 0
  const chart = rows.map(({ count }, i) => {
    const size = 100 * count / total
    const start = offset
    offset += size
    return count ? `<circle cx="60" cy="60" r="50" pathLength="100" fill="none" stroke-width="13"
      stroke="${colors[i]}" stroke-dasharray="${size} ${100 - size}" stroke-dashoffset="-${start}"/>` : ''
  }).join('')
  return `<div class="report-donut">
    <svg aria-hidden="true" viewBox="0 0 120 120">
      <g transform="rotate(-90 60 60)">${chart}</g>
      <text x="60" y="60" text-anchor="middle" font-size="20" font-weight="bold" fill="#222329">${total}</text>
      <text x="60" y="76" text-anchor="middle" font-size="11" fill="#65676f">首歌曲</text>
    </svg>
    <ul>${rows.map(({ label, count }, i) => `<li>
      <svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill="${colors[i]}"/></svg>
      ${label}<span>${count} 首 · ${ratio(count, total)}</span></li>`).join('')}</ul>
  </div>`
}

function card(title, body, note, modifier = '') {
  return `<section class="report-card ${modifier}">
    <h3>${title}</h3>${body}<p>${note}</p></section>`
}

function inquiry(key, action) {
  return `<div class="report-query">
    <button type="button" id="report${key}">${action}</button>
    <span id="report${key}Status" role="status"></span>
    <progress id="report${key}Progress" aria-label="${action}进度" hidden></progress>
    <div id="report${key}Result"></div>
  </div>`
}

function albumDetails({ rows, complete, partial, unknown }) {
  const summary = `<strong>已集齐 ${complete} 张 · 未集齐 ${partial} 张 · 无法确认 ${unknown} 张</strong>`
  if (!rows.length) return summary
  return `${summary}<details><summary>查看逐张核对结果</summary>
    <ul class="report-albums">${rows.map(({ label, total, matched, unmatched }) =>
      `<li><span>${escape(label)}</span><span>${matched} / ${total} 首${unmatched ? ' · 另有 ' + unmatched + ' 首未匹配' : ''}</span></li>`
    ).join('')}</ul></details>`
}

function styleDetails({ samples, lists, tagged, tags, failed }) {
  return `<p>抽取 ${samples} 首原曲，找到 ${lists} 张关联歌单，其中 ${tagged} 张有曲风标签。${failed ? failed + ' 次查询未取得结果。' : ''}</p>
    ${tags.length ? bars(tags, tagged, '张') : '暂无可用的曲风标签。'}`
}

function showReport(data) {
  const { total, artists, albums, decades, heat, scripts, missingAlbums, missingArtists, unavailableCount } = data
  return `<div class="report-totals">
      <div><strong>${total}</strong>可读歌曲</div>
      <div><strong>${artists.length}</strong>署名歌手</div>
      <div><strong>${albums.length}</strong>关联专辑</div>
    </div>
    <p class="report-note">按可读取的歌曲编号去重。${unavailableCount ? '有 ' + unavailableCount + ' 首无法读取，未计入下方统计。' : ''}只读分析，不会修改你的歌单。</p>
    <div class="report-grid">
      ${card('发行年代', bars(decades, total), '按网易云可查的发行年份统计，部分曲目可能使用再版年份。')}
      ${card('曲目热度', heatChart(heat, total), '网易云热度 90–100 为热门，1–50 为低热度，0 或缺失归为未知。')}
      ${card('收录最多的歌手', bars(artists.slice(0, 5), total),
        '按参与曲目数列出前五位。合唱歌曲为每位歌手各计一次。' + (missingArtists ? missingArtists + ' 首署名不完整。' : ''), 'report-rank')}
      ${card('收录最多的专辑', bars(albums.slice(0, 5), total),
        '按歌单中收录的曲目数列出前五张。' + (missingAlbums ? missingAlbums + ' 首没有专辑编号。' : ''), 'report-rank')}
      ${card('歌名文字', bars(scripts, total), '暂无可靠的演唱语种数据。这里只分析标题用字，不读取歌词。')}
      <section class="report-card">
        <h3>曲风参考</h3>
        <p>歌曲没有可靠的逐曲标签。可抽取最多 6 首原曲，查询最多 12 张关联公开歌单。每张歌单可有多个曲风标签，仅供参考。</p>
        ${inquiry('Styles', '查询关联曲风')}
      </section>
      <section class="report-card report-wide">
        <h3>专辑完整度</h3>
        <p>${albums.length ? '按需逐张查询 ' + albums.length + ' 张专辑，核对已收录的歌曲编号与可查曲目。无交集、空专辑或查询失败时不计为已集齐。' : '暂无可核对的专辑编号。'}</p>
        ${albums.length ? inquiry('Albums', '查询专辑完整度') : ''}
      </section>
    </div>
    <div class="report-share">
      <button type="button" id="reportDownload">${icon('download')}保存报告图片</button>
      <p>在本机生成 PNG，仅含汇总数字和分布，不含账号、歌单名、歌手名或曲目清单。</p>
      <span id="reportSaved" role="status"></span>
    </div>`
}

// Draw only aggregates and fixed labels. No screenshots, remote images,
// identifiers, timestamps, titles or free-form playlist tags in the export.
function saveCard({ total, artists, albums, decades, heat, scripts }, coverage, signal) {
  const canvas = document.createElement('canvas')
  const groups = [['发行年代', decades], ['曲目热度', heat], ['歌名文字', scripts]]
  canvas.width = 1080
  canvas.height = 540 + groups.reduce((sum, [, rows]) => sum + 100 + rows.length * 54, 0)
  const ctx = canvas.getContext('2d')
  const fill = (x, y, width, height, color) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, width, height)
  }
  const label = (value, x, y, size = 30, weight = 500, color = '#262832') => {
    ctx.fillStyle = color
    ctx.font = weight + ' ' + size + 'px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText(String(value), x, y)
  }
  fill(0, 0, canvas.width, canvas.height, '#fff')
  fill(0, 0, 1080, 335, '#fff0eb')
  label('拾音   /   歌单分析报告', 65, 95, 50, 700)
  for (let i = 0; i < 15; i++) {
    const h = [22, 48, 66, 45, 26, 12][i % 6]
    fill(790 + i * 15, 77 - h / 2, 8, h, colors[0])
  }
  for (const [i, count] of [total, artists.length, albums.length].entries()) {
    label(count, 65 + 340 * i, 211, 66, 700, '#b6352e')
    label(['可读歌曲', '署名歌手', '关联专辑'][i], 65 + 340 * i, 274)
  }
  let y = 355
  for (const [i, [name, rows]] of groups.entries()) {
    label(name, 65, y + 55, 38, 650)
    y += 100
    for (const { label: text, count } of rows) {
      label(text, 65, y + 10)
      fill(265, y - 11, 465, 22, '#efeff3')
      fill(265, y - 11, 465 * count / total, 22, colors[i])
      label(count + ' 首 · ' + ratio(count, total), 766, y + 10, 28)
      y += 54
    }
  }
  if (coverage) label('专辑核对   已集齐 ' + coverage.complete + ' 张   未集齐 ' + coverage.partial +
    ' 张   无法确认 ' + coverage.unknown + ' 张', 65, y + 38, 27)
  label('按可读曲目统计 · 歌名文字仅反映标题用字', 65, y + 106, 27, 500, '#65676f')
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (!blob) return reject(new Error())
    if (!signal.aborted) download(blob, '拾音-歌单分析报告.png', 'image/png')
    resolve()
  }, 'image/png'))
}

export async function openReport({ source, signal, expired, change, delay = 300 }) {
  if (signal.aborted) return
  const root = $('picker')
  root.innerHTML = `<div class="playlist-report">
    <div class="pick-heading"><h2>歌单分析报告</h2>
      <button type="button" class="subtle" id="reportChange">${icon('albums')}换个歌单</button>
    </div>
    <p class="pick-info">${escape(source.name)}</p>
    <div id="reportBody"></div>
  </div>`
  $('reportChange').onclick = change
  const body = $('reportBody')
  const sessionEnded = error => [401, 409].includes(error.status)
  async function start() {
    if (signal.aborted) return
    body.innerHTML = `<div class="pick-progress"><strong id="reportReading" role="status">正在读取原歌单</strong>
      <progress id="reportReadProgress" aria-label="读取原歌单进度"></progress>
      <button type="button" class="subtle" id="reportCancel">取消分析</button></div>`
    $('reportCancel').onclick = change
    try {
      const data = await readOriginals({
        source, api: request, signal, delay,
        onProgress({ done, total }) {
          if (signal.aborted) return
          $('reportReading').textContent = '正在读取原歌单 · ' + done + ' / ' + total
          $('reportReadProgress').max = Math.max(1, total)
          $('reportReadProgress').value = done
        },
      })
      if (!signal.aborted) ready(data)
    } catch (error) {
      if (signal.aborted) return
      if (sessionEnded(error)) return expired(error)
      body.replaceChildren(empty(error.message || '未能读取歌单。', 'alert', '重试', start))
    }
  }
  function ready(data) {
    const report = analyzePlaylist(data)
    body.innerHTML = showReport(report)
    let coverage
    let active
    const queries = [...body.querySelectorAll('.report-query button')]
    function bind(key, read, format) {
      const button = $('report' + key)
      const status = $('report' + key + 'Status')
      const bar = $('report' + key + 'Progress')
      const result = $('report' + key + 'Result')
      button.onclick = async () => {
        if (signal.aborted) return
        if (active) return active.abort()
        active = new AbortController()
        const cancel = () => active.abort()
        signal.addEventListener('abort', cancel, { once: true })
        for (const item of queries) item.disabled = item !== button
        button.textContent = '取消查询'
        bar.hidden = false
        const progress = (text, done, total) => {
          status.textContent = text + ' · ' + done + ' / ' + total
          bar.max = total
          bar.value = done
        }
        try {
          const response = await read({ signal: active.signal, delay, progress })
          throwIfAborted(active.signal)
          result.innerHTML = format(response)
          if (key === 'Albums') coverage = response
          status.textContent = '查询完成'
        } catch (error) {
          if (signal.aborted) return
          if (sessionEnded(error)) return expired(error)
          status.textContent = active.signal.aborted ? '已取消，本次未更新结果。'
            : error.status === 429 ? '请稍后重试。' : '查询中断，本次未更新结果。'
        } finally {
          signal.removeEventListener('abort', cancel)
          active = null
          if (!signal.aborted) {
            button.textContent = '重新查询' + (key === 'Albums' ? '专辑完整度' : '关联曲风')
            bar.hidden = true
            for (const item of queries) item.disabled = false
          }
        }
      }
    }
    bind('Styles', opts => referenceStyles(data.originals, source.id, opts), styleDetails)
    if (report.albums.length) bind('Albums', opts => inspectAlbums(report.albums, opts), albumDetails)
    const save = $('reportDownload')
    const saved = $('reportSaved')
    save.onclick = async () => {
      if (signal.aborted) return
      save.disabled = true
      try {
        await saveCard(report, coverage, signal)
        saved.textContent = '图片已生成。'
      } catch {
        saved.textContent = '图片生成失败，请更换浏览器后重试。'
      } finally {
        save.disabled = false
      }
    }
  }
  await start()
}
