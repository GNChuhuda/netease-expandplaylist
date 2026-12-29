import { icon } from './icons.mjs'
import { parseLibrary, makeLibrary } from './library.mjs'
import { $, dialog, closeDialog, download, toast } from './ui.mjs'

const project = 'https://github.com/GNChuhuda/netease-expandplaylist'
const maxBytes = 10 * 1024 * 1024

export function openLocal() {
  dialog(
    '用网易云账号扩展歌单',
    `
    <div class="tips">
      <p>离线版只在浏览器里处理曲库。你可以使用电脑上的本机版，或前往<a class="link" href="../">网页扫码版</a>，由云端临时处理网易云登录凭证。</p>
      <h3>已经启动本机版</h3>
      <p><a class="link" target="_blank" rel="noopener noreferrer" href="http://127.0.0.1:3789/">打开本机版扫码登录 ${icon(
        'external',
      )}</a></p>
      <h3>首次使用</h3>
      <p>安装 Node.js 22 或更新版本，<a class="link" href="${project}/archive/refs/heads/main.zip" rel="noreferrer" target="_blank">下载项目 ZIP</a> 并解压。Windows 下双击「启动歌单扩展.cmd」，保持窗口开启。其他系统请看 <a class="link" target="_blank" rel="noreferrer" href="${project}#readme">使用说明</a>。</p>
    </div>`,
    [['返回网页版']],
  )
}

export function saveLibrary(source, result, name, albumCache) {
  try {
    const library = makeLibrary(source, result, albumCache)
    // Keep the input playlist for repeatable previews and include the expanded one.
    const expandedId = Number(source.id) === 1 ? 2 : 1
    library.playlists.push({
      id: expandedId,
      name,
      songIds: result.songs.map((s) => Number(s.id)),
    })
    parseLibrary(library)
    const text = JSON.stringify(library)
    if (new Blob([text]).size > maxBytes)
      throw new Error('曲库超过 10 MB，请选择更小的歌单或导出歌曲 ID。')
    const safe = name.replace(/[\\/:*?"<>|]/g, '_')
    download(text, safe + '.library.json')
  } catch (error) {
    const note = $('fileError') || document.createElement('p')
    note.id = 'fileError'
    note.setAttribute('role', 'alert')
    note.className = 'notice'
    note.textContent = error.message
    $('content').prepend(note)
    $('content').scrollTop = 0
  }
}

export function configurePages(onLibrary) {
  $('historyNav').href = '#import'
  $('historyNav').innerHTML = icon('download') + '导入曲库'
  $('historyNav').querySelector('svg').style.transform = 'rotate(180deg)'
  $('login').innerHTML = icon('external') + '本机登录'
  $('visibility').hidden = true
  $('exportType').hidden = false
  document.querySelector('.fineprint').innerHTML =
    icon('shield') + '仅在浏览器内处理，不上传曲库'
  document.querySelector('.headline p').innerHTML =
    '从曲库补全每首歌所在的专辑，<span>自动去重并导出新歌单。</span>'

  function useLibrary(library) {
    $('demo').textContent = library ? '本地文件' : '示例模式'
    $('filters').hidden = !!library
    document.querySelector('.section-title').style.marginBottom = library
      ? '24px'
      : ''
    $('restore').hidden = !library
    onLibrary(library)
    closeDialog()
  }
  const restore = document.createElement('button')
  restore.id = 'restore'
  restore.className = 'icon-btn'
  restore.hidden = true
  restore.title = '移除导入曲库并返回示例'
  restore.setAttribute('aria-label', restore.title)
  restore.innerHTML = icon('x')
  restore.onclick = () => useLibrary(null)
  $('demo').after(restore)

  $('historyNav').onclick = (event) => {
    event.preventDefault()
    const signal = dialog(
      '导入曲库',
      `
      <div class="tips">
        <p>选择包含歌单、歌曲和专辑信息的 JSON 文件（最大 10 MB）。文件只在本页使用，刷新页面即可清除。</p>
        <p>可以在本机版的扩展预览中选择「导出曲库」，也可以按<a class="link" href="example.library.json" download>示例文件 ${icon(
          'download',
        )}</a>整理数据。只有歌曲 ID 的旧备份缺少专辑信息，无法直接扩展。</p>
        <p class="notice" role="alert" id="importError" hidden></p>
        <input type="file" id="libraryFile" accept=".json,application/json" hidden>
      </div>`,
      [['取消'], ['选择 JSON 文件', () => $('libraryFile').click(), 'primary']],
    )
    $('libraryFile').onchange = async (event) => {
      const file = event.target.files[0]
      if (!file) return
      event.target.value = ''
      try {
        if (file.size > maxBytes)
          throw new Error('文件超过 10 MB，请选择较小的曲库。')
        const parsed = JSON.parse(await file.text())
        if (signal.aborted) return
        const library = parseLibrary(parsed)
        useLibrary(library)
        toast('已导入 ' + library.playlists.length + ' 个歌单')
      } catch (error) {
        if (signal.aborted) return
        $('importError').textContent =
          error instanceof SyntaxError
            ? '文件不是有效的 JSON 格式。'
            : error.message
        $('importError').hidden = false
      }
    }
  }
  if ($('userGuide')) {
    $('help').onclick = () => $('userGuide').showModal()
    return
  }
  $('help').onclick = () =>
    dialog(
      '网页版使用帮助',
      `
    <div class="tips">
      <h3>1　选择或导入歌单</h3>
      <p>使用示例歌单，或通过「导入曲库」选择本地 JSON 文件。只使用文件里现有的歌曲和专辑信息。</p>
      <h3>2　预览并下载</h3>
      <p>默认补全普通专辑，可在「额外扩展」勾选其他类型。JSON 曲库保留原歌单、扩展歌单和跳过的专辑候选曲目，方便再选。TXT 只导出扩展后的歌曲 ID。</p>
      <h3>3　需要写入网易云音乐？</h3>
      <p>点击「本机登录」查看启动步骤。网页版不访问网易云账号，不保存扩展记录。</p>
    </div>`,
      [['知道了', null, 'primary']],
    )
}
