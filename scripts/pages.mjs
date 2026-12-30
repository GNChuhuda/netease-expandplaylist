import { mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { API_ORIGIN } from '../web/endpoint.mjs'
import { withGuide, guideImages } from './guide.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = join(root, 'dist', 'pages')
const shared = ['album-types.mjs', 'expand.mjs']
const online = [
  ...shared, 'entry.mjs', 'endpoint.mjs', 'icons.mjs', 'index.html',
  'logo.svg', 'picker.mjs', 'preview.mjs', 'record.svg', 'selection.mjs',
  'studio.css', 'studio.mjs', 'ui.mjs', 'guide.mjs', 'guide.css',
  'recommend.mjs', 'evaluation.mjs', 'discovery.mjs', 'discover-view.mjs', 'discover.css',
  'filter-state.mjs', 'balance.mjs', 'star-note.woff2', 'star-note-OFL.txt',
  'profiles.mjs', 'fusion.mjs', 'fusion-view.mjs',
  'report.mjs', 'report.css', 'drafts.mjs', 'resume.mjs', 'transfer-view.mjs', 'workflow.css',
  'auto-draft.mjs', 'auto-save.mjs',
]
const offline = [
  ...shared, 'covers.png', 'demo.mjs', 'example.library.json', 'icons.mjs',
  'index.html', 'library.mjs', 'logo.svg', 'pages.mjs', 'preview.mjs',
  'record.svg', 'studio.css', 'studio.mjs', 'ui.mjs',
]
const worker = /^https:\/\/shiyin-playlist\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/
const origin = process.argv[2] ?? API_ORIGIN
const backup = origin === 'https://shiyin-playlist.netease-expandplaylist.workers.dev'
  ? 'https://shiyin-connect.pages.dev' : ''
if (!worker.test(origin) || origin.includes('.example.')) {
  throw new Error('请指定自己已部署的 shiyin-playlist Worker 的 HTTPS 来源。')
}
const html = await readFile(join(root, 'web', 'index.html'), 'utf8')
const manual = await readFile(join(root, 'USER_GUIDE.md'), 'utf8')
if (!html.includes("connect-src 'none';")) throw new Error('请检查网页的连接来源限制。')
await mkdir(join(out, 'offline'), { recursive: true })
for (const [folder, names, destination] of [['web', online, out], ['docs', offline, join(out, 'offline')]]) {
  const allowed = new Set(names)
  if (destination === out) {
    allowed.add('.nojekyll')
    allowed.add('offline')
    allowed.add('shiyin-guide.pdf')
    for (const image of guideImages) allowed.add(image.file)
  }
  for (const entry of await readdir(destination, { withFileTypes: true })) {
    if (!allowed.has(entry.name) || entry.isSymbolicLink()) throw new Error('构建目录内存在非发布文件，已中止。')
  }
  for (const name of names) {
    const target = join(destination, name)
    if (destination === out && name === 'endpoint.mjs') {
      await writeFile(target, 'export const API_ORIGIN = ' + JSON.stringify(origin) +
        '\nexport const BACKUP_ORIGIN = ' + JSON.stringify(backup) + '\n')
    } else if (name === 'index.html') {
      const isOffline = folder === 'docs'
      const template = isOffline
        ? await readFile(join(root, folder, name), 'utf8')
        : html.replace("connect-src 'none';", 'connect-src ' + [origin, backup].filter(Boolean).join(' ') + ';')
      await writeFile(target, withGuide(template, manual, isOffline))
    } else {
      await copyFile(join(root, shared.includes(name) ? 'docs' : folder, name), target)
    }
  }
}
await writeFile(join(out, '.nojekyll'), '')
await copyFile(join(root, 'guide', 'shiyin-guide.pdf'), join(out, 'shiyin-guide.pdf'))
for (const { source, file } of guideImages) await copyFile(join(root, source), join(out, file))
console.log('Pages ready in dist/pages. Public API origin:', origin)
