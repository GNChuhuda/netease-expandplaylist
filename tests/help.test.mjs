import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { parseHTML } from 'linkedom'
import { withGuide } from '../scripts/guide.mjs'

const source = name => readFile(new URL('../' + name, import.meta.url), 'utf8')
const markdown = await source('USER_GUIDE.md')
const guideCss = await source('web/guide.css')
const titles = [...markdown.matchAll(/^## (.+)$/gm)].map(match => match[1].trim())
const illustrations = [
  ['快速上手', 'choose'],
  ['全部扩展', 'extra'],
  ['自选歌曲', 'pick'],
  ['智能推荐', 'discover'],
  ['创建与备份', 'preview'],
]

test('手写字由本站提供，附带字体许可', async () => {
  assert.match(guideCss, /url\(['"]\.\/star-note\.woff2['"]\)/)
  const font = await readFile(new URL('../web/star-note.woff2', import.meta.url))
  assert.equal(font.toString('ascii', 0, 4), 'wOF2')
  assert.match(await source('web/star-note-OFL.txt'), /SIL Open Font License/)
  assert.match(await source('web/index.html'), /font-src 'self';/)
})

for (const offline of [false, true]) {
  const dir = offline ? 'docs' : 'web'
  const template = await source(dir + '/index.html')
  const page = withGuide(template, markdown, offline)
  const prefix = offline ? '../' : './'
  test(dir + ' 站内手册包含所有章节和本地 PDF，章节切换不会改变网页地址', () => {
    const guide = page.match(/<dialog id="userGuide"[\s\S]+?<\/dialog>/)[0]
    const start = offline ? titles.indexOf('离线练习') + 1 : 0
    assert.ok(guide.includes('data-start="' + start + '"'))
    assert.ok(guide.includes('评估推荐'))
    assert.ok(guide.includes('按我的账号排除'))
    assert.ok(guide.includes('四项默认都关闭'))
    for (const [i, name] of ['快速上手', ...titles].entries()) {
      assert.ok(guide.includes('<h3 id="topic-' + i + '">' + name + '</h3>'))
      assert.ok(guide.includes('data-topic="' + i + '"'))
    }
    assert.ok(guide.includes('多人同时使用会互相影响吗'))
    assert.ok(guide.includes('海风来信'))
    assert.ok(guide.includes('怎样保留原曲并只加两首新歌'))
    const { document } = parseHTML(page)
    const chapters = document.querySelectorAll('#guidePage section')
    assert.equal(chapters[start].querySelector('h3').textContent, offline ? '离线练习' : '快速上手')
    const fusion = [...chapters].find(topic => topic.querySelector('h3').textContent === '歌单融合')
    const jump = [...chapters[0].querySelectorAll('.guide-ref')].find(button => button.textContent === '歌单融合')
    assert.equal(chapters[jump.dataset.topic], fusion)
    for (const action of ['合并去重', '取交集', '取差集', '混合推荐', '加权推荐'])
      assert.ok(fusion.textContent.includes(action))
    for (const [title, controls] of [
      ['歌单分析', ['查询关联曲风', '查询专辑完整度', '保存报告图片']],
      ['选歌草稿', ['保存选歌草稿', '导入选歌草稿', '恢复草稿', '账号过滤默认关闭']],
      ['创建与备份', ['确认创建', '下载续写文件', '不能用于续写']],
      ['追加与续写', ['追加到已有歌单', '核对曲目', '核对续写', '导入续写文件', '确认追加']],
    ]) {
      const jump = [...document.querySelectorAll('#guidePage .guide-ref')].find(link => link.textContent === title)
      const chapter = chapters[jump.dataset.topic]
      assert.equal(chapter.querySelector('h3').textContent, title)
      for (const label of controls) assert.ok(chapter.textContent.includes(label))
    }
    assert.match(guide, /workers\.dev 和 pages\.dev/)
    assert.doesNotMatch(guide, /原歌单始终保留|原歌单不会改变/)
    for (const topic of ['哪些伴奏会被跳过', '怎样按专辑选歌', '怎样选择推荐模式', '深度搜索', '沧海遗珠'])
      assert.ok(guide.includes(topic))
    const download = document.querySelector('#userGuide a.guide-download[download]')
    assert.equal(download.getAttribute('href'), prefix + 'shiyin-guide.pdf')
    assert.equal(download.textContent.trim(), '图文手册 PDF')
    for (const file of ['guide.css', 'guide.mjs'])
      assert.ok(page.includes('="' + prefix + file + '"'))
    assert.doesNotMatch(guide, /href="#|raw\.githubusercontent|README\.md|undefined|<iframe|<script/)
    const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map(match => match[1])
    assert.equal(ids.length, new Set(ids).size)
  })
  test(dir + ' 图文帮助在对应章节提供可放大的本站截图', async () => {
    const { document } = parseHTML(page)
    const images = document.querySelectorAll('#userGuide img[src]')
    assert.equal(images.length, illustrations.length)
    for (const [i, [chapter, name]] of illustrations.entries()) {
      const img = images[i]
      assert.equal(img.closest('section').querySelector('h3').textContent, chapter)
      assert.equal(img.getAttribute('src'), prefix + 'guide-' + name + '.png')
      assert.equal(img.getAttribute('loading'), 'lazy')
      assert.ok(img.getAttribute('alt')?.trim())
      const figure = img.closest('figure')
      assert.ok(figure.querySelector('button'))
      assert.ok(figure.querySelector('figcaption')?.textContent.trim())
      const png = await readFile(new URL('../guide/readme/' + name + '.png', import.meta.url))
      assert.equal(Number(img.getAttribute('width')), png.readUInt32BE(16))
      assert.equal(Number(img.getAttribute('height')), png.readUInt32BE(20))
    }
  })
  test(dir + ' 手册构建拒绝外链、目录穿越和未列入清单的图片', () => {
    const allowed = 'guide/readme/choose.png'
    assert.ok(markdown.includes(allowed))
    for (const path of ['https://other.example/choose.png', 'guide/readme/../choose.png', 'guide/readme/other.png']) {
      assert.throws(() => withGuide(template, markdown.replace(allowed, path), offline), path)
    }
  })
  test(dir + ' 顶栏手写提示和箭头均链接到仓库，不加载外部脚本、字体或嵌入内容', () => {
    const repo = 'https://github.com/GNChuhuda/netease-expandplaylist'
    const { document } = parseHTML(page)
    const stars = document.querySelectorAll('header .account a.project-star')
    assert.equal(stars.length, 1)
    assert.equal(stars[0].getAttribute('href'), repo)
    const note = stars[0].querySelector('.star-note')
    assert.equal(note?.textContent.replace(/\s/g, ''), '喜欢拾音？开源代码在这，来收藏！')
    assert.equal(note.closest('a'), stars[0])
    const paths = stars[0].querySelectorAll('svg.star-arrow path')
    assert.ok([...paths].some(path => /[acqst]/i.test(path.getAttribute('d'))))
    const links = [...page.matchAll(/<a [^>]*href="https:\/\/github\.com[^"]+"[^>]*>/g)]
    assert.equal(links.length, 2)
    for (const [tag] of links) {
      assert.ok(tag.includes('href="' + repo + '"'))
      assert.ok(tag.includes('target="_blank" rel="noopener noreferrer"'))
    }
    assert.equal(document.querySelector('iframe, object, embed'), null)
    for (const el of document.querySelectorAll('script[src], link[href]'))
      assert.doesNotMatch(el.getAttribute('src') || el.getAttribute('href'), /^(?:https?:)?\/\//i)
    assert.doesNotMatch(page + guideCss, /(?:@import\s+|url\(\s*)['"]?(?:https?:)?\/\//i)
    assert.throws(() => withGuide(template, markdown + '\n\n[test](https://other.example)', offline))
    assert.throws(() => withGuide(template, markdown + '\n\n<script>bad()</script>', offline))
  })
}
