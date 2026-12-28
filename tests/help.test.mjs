import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { withGuide } from '../scripts/guide.mjs'

const source = name => readFile(new URL('../' + name, import.meta.url), 'utf8')
const markdown = await source('USER_GUIDE.md')
const titles = [...markdown.matchAll(/^## (.+)$/gm)].map(match => match[1].trim())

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
  test(dir + ' 仓库入口仅为新标签链接，不加载第三方脚本', () => {
    const repo = 'https://github.com/GNChuhuda/netease-expandplaylist'
    const links = [...page.matchAll(/<a [^>]*href="https:\/\/github\.com[^"]+"[^>]*>/g)]
    assert.equal(links.length, 2)
    for (const [tag] of links) {
      assert.ok(tag.includes('href="' + repo + '"'))
      assert.ok(tag.includes('target="_blank" rel="noopener noreferrer"'))
    }
    assert.doesNotMatch(page, /<script[^>]+src="https?:/)
    assert.throws(() => withGuide(template, markdown + '\n\n[test](https://other.example)', offline))
    assert.throws(() => withGuide(template, markdown + '\n\n<script>bad()</script>', offline))
  })
}
