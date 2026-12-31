import { $, dialog, closeDialog, escape } from './ui.mjs'
import { readDraft, serializeDraft } from './drafts.mjs'
import { DraftConflict, draftId, openAutoDraft, purgeExpiredDrafts } from './auto-draft.mjs'

const labels = { custom: '自选歌曲', discover: '智能推荐', mix: '混合推荐', weighted: '加权推荐' }
const modeLabel = entry => labels[entry.operation || entry.mode]
const timestamp = when => new Date(when).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
})
function describe(entry, library) {
  if (entry.damaged) return { title: '无法读取的草稿', issue: '草稿数据异常，可以单独清除。' }
  const sources = entry.sourceIds.map(id => library.get(id))
  const title = sources.map(item => item?.name || '未找到来源歌单').join('、')
  const issue = sources.some(item => !item?.count) ? '来源歌单暂不可用，请刷新歌单后重试。' : ''
  return { title, issue }
}

function entryMarkup(entry, { title, issue }) {
  const batch = entry.number ? ' · 第 ' + entry.number + ' 批' : ''
  const detail = entry.damaged ? '' :
    '<div class="draft-details"><span class="draft-mode">' + escape(modeLabel(entry)) +
    '</span><span>已选 ' + escape(entry.selectedCount) + ' 首' + escape(batch) + '</span></div>'
  const name = entry.name && entry.name !== title ? ' · ' + entry.name : ''
  return '<article class="draft-entry"><div><strong>' + escape(title) + '</strong>' +
    detail + '<small>' + escape(timestamp(entry.updated) + name) + '</small>' +
    (issue ? '<small class="draft-issue">' + escape(issue) + '</small>' : '') +
    '</div><div class="draft-actions">' +
    '<button type="button" class="primary" data-resume' + (issue ? ' disabled' : '') + '>继续选歌</button>' +
    '<button type="button" class="subtle" data-remove>清除草稿</button></div></article>'
}

// Edits belong to the source and mode captured at the time of the edit.
// Rendering, opening another list and background recommendation work are read-only.
export function bindAutoSave({ current, restore }) {
  const toggle = $('autoSave'), resume = $('continueDraft'), clear = $('clearDraft')
  const panel = $('autoPanel'), status = $('autoStatus'), browse = $('draftList')
  let session
  purgeExpiredDrafts().catch(() => {})
  window.addEventListener('beforeunload', event => {
    if (!session?.pending.size) return
    event.preventDefault()
    event.returnValue = true
  })

  // A playlist may have several modes. A fresh picker with no picks must
  // not clear a stored draft just because it has the same playlist ID.
  function context(s, view) {
    const items = s.store?.list() || []
    const id = view.visible ? draftId(view) : null
    const match = items.find(item => item.id === id)
    const here = match && s.views.get(id)?.has(view.cache) && view.selection?.size
    return { items, match, here, next: match || items[0] }
  }
  function render() {
    const s = session
    panel.hidden = !s
    if (!s) {
      toggle.checked = false
      browse.hidden = resume.hidden = clear.hidden = true
      status.textContent = $('draftCount').textContent = ''
      return
    }
    const view = current()
    const { items, match, here, next } = context(s, view)
    const busy = s.pending.size > 0 || s.reading
    toggle.disabled = !s.store || s.resetting
    toggle.checked = !!s.store && !s.store.disabled
    browse.hidden = !items.length
    browse.disabled = busy || !view.library
    $('draftCount').textContent = String(items.length)
    resume.hidden = !next || next.damaged || !!(here && !s.errors.has(next.id))
    resume.disabled = busy || !view.library
    clear.hidden = !match && (items.length !== 1 || view.visible)
    clear.disabled = busy
    const error = s.error || s.errors.get(match?.id) || s.errors.get(s.lastAction)
    status.classList.toggle('warning', !!error)
    let text
    if (error) text = error
    else if (s.pending.size) text = '正在保存…'
    else if (!s.store) text = '正在检查本机草稿…'
    else if (s.store.disabled) text = '已关闭，此账号的选歌进度不会保存在本机。'
    else if (!next) text = '勾选后加密保存在此浏览器，按歌单和模式分开保存，30 天未更新后过期。'
    else if (here) text = '已自动保存 · ' + timestamp(next.updated) + ' · 仅此浏览器'
    else if (next.damaged) text = '有一份草稿无法读取，请打开「我的草稿」查看。'
    else if (match) text = '本歌单有' + modeLabel(match) + '草稿，已选 ' + match.selectedCount + ' 首。可继续选歌，新勾选会更新这份草稿。'
    else {
      const source = view.library?.find(item => Number(item.id) === next.sourceIds[0])
      const title = source?.name || next.name || '本机草稿'
      text = '最近 · ' + title + (next.sourceIds.length > 1 ? ' 等 ' + next.sourceIds.length + ' 张' : '') +
        ' · ' + modeLabel(next) + ' · 已选 ' + next.selectedCount + ' 首'
    }
    if (status.textContent !== text) status.textContent = text
  }

  function signIn(user, secret) {
    const previous = session
    session = user ? { user, tail: Promise.resolve(), views: new Map(), pending: new Map(), errors: new Map() } : null
    if (previous) previous.tail.then(() => previous.store?.close())
    render()
    const s = session
    if (!s) return
    s.ready = openAutoDraft(secret).then(store => {
      if (session !== s) return store.close()
      s.store = store
      render()
    }, () => {
      if (session !== s) return
      s.error = '无法启用加密存储，请用「保存选歌草稿」下载备份。'
      render()
    })
  }

  function fail(s, id, error, message) {
    s.lastAction = id
    s.errors.set(id, error instanceof DraftConflict
      ? '另一标签页已更改草稿或保存设置。请先下载当前选歌备份，再刷新登录。' : message)
  }

  // Coalesce rapid edits only for an identical source/mode. A -> B -> A
  // must commit both B and the last A. Opt-out cancels every queued edit.
  function enqueue(s, id, action, message) {
    const token = {}
    const latest = () => s.pending.get(id) === token
    s.pending.set(id, token)
    s.lastAction = id
    s.errors.delete(id)
    render()
    s.tail = s.tail.then(async () => {
      if (latest()) await action(latest)
    }).catch(error => {
      if (latest()) fail(s, id, error, message)
    }).then(() => {
      if (!latest()) return
      s.pending.delete(id)
      if (id === null) s.resetting = false
      if (session === s) render()
    })
  }
  function edited() {
    const s = session
    if (!s?.store || s.store.disabled || s.resetting) return
    const view = current()
    const id = draftId(view)
    if (!id || !view.visible || !view.selection) return
    if (!view.selection.size) {
      if (s.views.get(id)?.has(view.cache)) remove(s, id)
      return
    }
    s.views.set(id, new WeakSet([view.cache]))
    const snapshot = serializeDraft({ user: s.user, ...view }).catch(() => null)
    enqueue(s, id, async latest => {
      const text = await snapshot
      if (!latest()) return
      if (!text) throw new Error()
      await s.store.save(text)
    }, '本次未能保存，请检查浏览器空间或下载草稿备份。')
  }

  function remove(s, id) {
    s.views.delete(id)
    enqueue(s, id, async () => {
      if (s.store.list().some(item => item.id === id)) await s.store.remove(id)
    }, '未能清除这份本机草稿，请重试。')
  }
  function confirmRemove(s, entry) {
    if (session !== s || !entry || s.resetting) return
    const library = new Map((current().library || []).map(p => [Number(p.id), p]))
    const { title } = describe(entry, library)
    const label = entry.damaged ? title : title + ' · ' + modeLabel(entry)
    const confirm = dialog('清除本机草稿',
      '<p>仅删除「' + escape(label) + '」这份草稿。其他草稿、当前勾选和已下载文件都会保留。</p>' +
      '<p>下次修改选歌进度时，会重新自动保存。</p>',
      [['取消'], ['确认清除', () => {
        if (session !== s || confirm.aborted) return
        closeDialog()
        remove(s, entry.id)
      }, 'primary']])
  }
  clear.onclick = () => {
    const s = session
    if (!s?.store || s.pending.size) return
    const { items, match } = context(s, current())
    confirmRemove(s, match || (items.length === 1 ? items[0] : null))
  }

  function setDisabled(s, disabled) {
    s.resetting = true
    s.views.clear()
    s.pending.clear()
    s.errors.clear()
    enqueue(s, null, () => s.store.setDisabled(disabled),
      '未能更改自动保存，请重试。共用设备请清除此网站的浏览器数据。')
    if (!disabled) s.tail.then(() => { if (s === session && !s.store.disabled) edited() })
  }
  toggle.onchange = () => {
    const s = session
    if (!s?.store || s.resetting) return
    toggle.checked = !s.store.disabled
    if (s.store.disabled) return setDisabled(s, false)
    const confirm = dialog('关闭自动保存',
      '<p>将清除此账号在此浏览器中的<strong>全部自动草稿</strong>，并停止保存新的选歌进度。</p>' +
      '<p>当前勾选、已下载文件和其他账号的草稿都会保留。</p>',
      [['取消'], ['关闭并清除', () => {
        if (session !== s || confirm.aborted) return
        closeDialog()
        setDisabled(s, true)
      }, 'primary']])
  }

  async function open(s, entry) {
    const view = current()
    if (s !== session || !entry || s.reading || s.pending.size || !view.library) return
    s.reading = true
    render()
    const signal = dialog('继续选歌', '<p>正在本机解密并核对歌单…</p>', [['取消']])
    try {
      const file = await s.store.read(entry.id)
      const draft = await readDraft({ file, user: s.user, playlists: view.library })
      if (session !== s || signal.aborted || view.library !== current().library) return
      closeDialog()
      s.errors.delete(entry.id)
      s.lastAction = entry.id
      restore(draft)
      s.views.set(entry.id, new WeakSet([current().cache]))
    } catch (error) {
      if (session !== s || signal.aborted) return
      closeDialog()
      fail(s, entry.id, error, '无法恢复这份草稿，请检查来源歌单，或在「我的草稿」里选择其他草稿。')
    } finally {
      s.reading = false
      if (session === s) render()
    }
  }
  resume.onclick = () => {
    const s = session
    if (s?.store) return open(s, context(s, current()).next)
  }
  browse.onclick = () => {
    const s = session, view = current()
    if (!s?.store || s.reading || s.pending.size || !view.library) return
    const items = s.store.list()
    const library = new Map(view.library.map(p => [Number(p.id), p]))
    const descriptions = items.map(entry => describe(entry, library))
    const signal = dialog('我的草稿',
      '<div class="draft-catalog"><p>按最近保存时间排列。每份草稿在 30 天未更新后过期。</p>' +
      (items.length > 5 ? '<label class="search"><input type="search" id="draftSearch" autocomplete="off" placeholder="搜索歌单名或模式" aria-label="搜索草稿"></label>' : '') +
      items.map((entry, i) => entryMarkup(entry, descriptions[i])).join('') +
      '<p id="draftEmpty" hidden>没有匹配的草稿。</p></div>', [['关闭']], { wide: true })
    const nodes = [...$('content').querySelectorAll('.draft-entry')]
    nodes.forEach((row, i) => {
      row.querySelector('[data-resume]').onclick = () => { if (!signal.aborted) return open(s, items[i]) }
      row.querySelector('[data-remove]').onclick = () => { if (!signal.aborted) confirmRemove(s, items[i]) }
    })
    const search = $('draftSearch')
    if (search) search.oninput = () => {
      const query = search.value.trim().toLowerCase()
      nodes.forEach((row, i) => {
        const term = [descriptions[i].title, items[i].name, modeLabel(items[i])].join(' ')
        row.hidden = !term.toLowerCase().includes(query)
      })
      $('draftEmpty').hidden = nodes.some(row => !row.hidden)
    }
  }
  return { signIn, render, edited, get ready() { return session?.ready } }
}
