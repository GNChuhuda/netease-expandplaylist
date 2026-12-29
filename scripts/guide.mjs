import { Marked } from 'marked'
import { icon } from '../web/icons.mjs'

const repository = 'https://github.com/GNChuhuda/netease-expandplaylist'
const site = 'https://gnchuhuda.github.io/netease-expandplaylist/'
const star = '<svg class="guide-star" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3 6.5 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-5 7-1Z" stroke-linejoin="round"/></svg>'
const external = 'target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"'
const repoLink = `href="${repository}" ${external}`
const titles = ['快速上手', '扫码登录', '全部扩展', '自选歌曲', '智能推荐', '歌单融合', '歌单分析',
  '选歌草稿', '创建与备份', '追加与续写', '离线练习', '常见问题', '隐私与退出']
const symbols = ['disc', 'qr', 'albums', 'list', 'sparkles', 'merge', 'report',
  'restore', 'download', 'history', 'grid', 'help', 'shield']

// Only these public README illustrations may be embedded or copied into Pages.
export const guideImages = [
  ['choose', 1650, 1173], ['extra', 1650, 291], ['pick', 1650, 881],
  ['discover', 1109, 1047], ['preview', 945, 966],
].map(([name, width, height]) => ({
  source: 'guide/readme/' + name + '.png', file: 'guide-' + name + '.png', width, height,
}))

function plain(text) {
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// Compile the checked-in manual into both static pages. No runtime markdown
// dependency, account data, analytics request or third-party iframe is needed.
export function withGuide(template, markdown, offline = false) {
  const base = offline ? '../' : './'
  const pages = markdown.replaceAll('\r', '').trim().split(/^## /m)
  // The README, PDF, site links and TOC in the Markdown are replaced by
  // controls in the reader. Keep the actual instructions in one source.
  const first = pages.shift().split('\n\n').filter(p => !p.startsWith('# ') && !p.startsWith('['))
  const chapters = [titles[0] + '\n' + first.join('\n\n'), ...pages]
  if (chapters.length !== titles.length) throw Error('手册目录已更改，请同步章节。')

  const md = new Marked({
    renderer: {
      html() { throw Error('手册不支持内嵌 HTML。') },
      image() { throw Error('手册配图应独占一段。') },
      paragraph({ tokens }) {
        if (tokens.length !== 1 || tokens[0].type !== 'image')
          return '<p>' + this.parser.parseInline(tokens) + '</p>\n'
        const { href, text, title } = tokens[0]
        const image = guideImages.find(item => item.source === href)
        if (!image || !text.trim() || !title?.trim()) throw Error('请检查手册配图来源、描述和图注。')
        const shape = image.width > image.height * 1.2 ? 'wide' : 'square'
        return `<figure class="guide-figure" data-shape="${shape}">
          <button type="button" aria-haspopup="dialog" aria-controls="guideZoom">
            <img loading="lazy" decoding="async" src="${base}${image.file}" width="${image.width}" height="${image.height}" alt="${plain(text)}">
            <span>${icon('search')}查看大图</span>
          </button>
          <figcaption>${plain(title)}</figcaption>
        </figure>\n`
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens)
        if (href.startsWith('#')) {
          const index = titles.indexOf(decodeURIComponent(href.slice(1)))
          if (index === -1) throw Error('手册章节不存在。')
          return `<button class="guide-ref" data-topic="${index}">${text}</button>`
        }
        if (href !== site && href !== site + 'offline/') throw Error('请检查手册链接。')
        const toOffline = href !== site
        if (toOffline === offline) return text
        return `<a href="${toOffline ? './offline/' : '../'}" ${external}>${text}</a>`
      },
      heading({tokens}) {
        return '<h4>' + this.parser.parseInline(tokens) + '</h4>'
      },
    },
  })
  const sections = chapters.map((chapter, i) => {
    const [title, ...rest] = chapter.trim().split('\n')
    if (title !== titles[i]) throw Error('请检查手册章节顺序。')
    const source = rest.join('\n').replace(/^\[回到扫码版\].*$/m, '')
    const content = md.parse(source)
    return `<section class="guide-chapter" aria-labelledby="topic-${i}" ${i === 0 ? '' : 'hidden'}>
      <h3 id="topic-${i}">${title}</h3>${content}</section>`
  }).join('\n')
  const headerLink = `<a class="project-star" ${repoLink} title="喜欢拾音？去 GitHub 点个 Star 收藏" aria-label="在 GitHub 查看拾音仓库，喜欢的话点个 Star 收藏（新标签页）">
      <span class="star-note" aria-hidden="true">
        <span class="star-copy">
          <span class="star-lead">喜欢拾音？</span>
          <span>开源代码在这，<span class="star-invite">来收藏！<svg viewBox="0 0 80 9" fill="currentColor"><path d="M1 7Q29 -1 77 3Q81 4 78 5Q37 3 2 9Z"/></svg></span></span>
        </span>
        <svg class="star-arrow" viewBox="0 0 66 36" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M2 23C15 33 36 32 33 15C31 4 17 11 25 22C32 31 48 25 62 11M49 13Q57 13 63 10Q61 17 60 24"/>
        </svg>
      </span>
      <span class="star-badge"><span class="star-source">GitHub</span>${star}Star</span>
    </a>`
  const reader = `
    <dialog id="userGuide" aria-labelledby="guideTitle" data-start="${offline ? titles.indexOf('离线练习') : 0}">
      <header>
        <h2 id="guideTitle">${icon('help')}使用帮助</h2>
        <a class="guide-download" href="${base}shiyin-guide.pdf" download="拾音网页版使用手册.pdf">
          ${icon('download')}图文手册 PDF</a>
        <button class="icon-btn" id="guideClose" aria-label="关闭使用帮助" autofocus>${icon('x')}</button>
      </header>
      <div class="guide-main">
        <div id="guideMenu" role="group" aria-label="手册目录">
          ${titles.map((name,i) => `<button data-topic="${i}">${icon(symbols[i])}${name}</button>`).join('')}
        </div>
        <label class="guide-compact">手册目录
          <select id="guideSelect" aria-label="选择章节">
            ${titles.map((name,i) => `<option value="${i}">${name}</option>`).join('')}
          </select>
        </label>
        <article id="guidePage" tabindex="0" aria-label="手册正文">${sections}</article>
      </div>
      <footer>
        <a class="guide-support" ${repoLink}>${star}<span>喜欢拾音？</span>去 GitHub 点个 Star</a>
        <div class="guide-pager">
          <button id="guidePrev" aria-label="上一节">上一节</button>
          <span id="guideCount" aria-live="polite"></span>
          <button id="guideNext">下一节</button>
        </div>
      </footer>
    </dialog>
    <dialog id="guideZoom" aria-labelledby="guideZoomTitle">
      <header>
        <h2 id="guideZoomTitle">操作示例</h2>
        <button id="guideScale" type="button" aria-controls="guideCanvas">放大</button>
        <button id="guideZoomClose" class="icon-btn" type="button" aria-label="关闭大图" autofocus>${icon('x')}</button>
      </header>
      <div id="guideCanvas" tabindex="0" role="region" aria-label="示例图片"></div>
    </dialog>`
  const slot = '<div class="account">'
  if (!template.includes(slot) || !template.includes('id="help"')) throw Error('缺少使用帮助入口。')
  return template.replace(/^ *<\/head>/m, `    <link rel="stylesheet" href="${base}guide.css" />
    <script type="module" src="${base}guide.mjs"></script>
  </head>`)
    .replace(slot, () => slot + '\n          ' + headerLink)
    .replace('id="help"', 'id="help" aria-controls="userGuide" aria-haspopup="dialog"')
    .replace(/^ *<\/body>/m, () => reader + '\n  </body>')
}
