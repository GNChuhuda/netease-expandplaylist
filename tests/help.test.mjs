import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { parseHTML } from 'linkedom'
import { withGuide } from '../scripts/guide.mjs'

const source = name => readFile(new URL('../' + name, import.meta.url), 'utf8')
const markdown = await source('USER_GUIDE.md')
const guideCss = await source('web/guide.css')
const titles = [...markdown.matchAll(/^## (.+)$/gm)].map(match => match[1].trim())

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
    assert.ok(guide.includes('data-start="' + (offline ? 6 : 0) + '"'))
    assert.ok(guide.includes('评估推荐'))
    assert.ok(guide.includes('按我的账号排除'))
    assert.ok(guide.includes('四项默认都关闭'))
    for (const [i, name] of ['快速上手', ...titles].entries()) {
      assert.ok(guide.includes('<h3 id="topic-' + i + '">' + name + '</h3>'))
      assert.ok(guide.includes('data-topic="' + i + '"'))
    }
    assert.ok(guide.includes('多人同时使用会互相影响吗'))
    assert.ok(guide.includes('海风来信'))
    assert.ok(guide.includes('14 首'))
    assert.ok(guide.includes('href="' + prefix + 'shiyin-guide.pdf" download'))
    for (const file of ['guide.css', 'guide.mjs'])
      assert.ok(page.includes('="' + prefix + file + '"'))
    assert.doesNotMatch(guide, /href="#|raw\.githubusercontent|README\.md|undefined|<iframe|<script/)
    const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map(match => match[1])
    assert.equal(ids.length, new Set(ids).size)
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
