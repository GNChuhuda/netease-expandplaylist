import { $, dialog, closeDialog } from './ui.mjs'
import { readDraft, serializeDraft } from './drafts.mjs'
import { DraftConflict, openAutoDraft, purgeExpiredDrafts } from './auto-draft.mjs'

// Save on edits only. Rendering, filtering a list, prefetching and opening a
// different playlist must never replace the user's last selection.
export function bindAutoSave({ current, restore }) {
  const toggle = $('autoSave'), resume = $('continueDraft'), clear = $('clearDraft')
  const panel = $('autoPanel'), status = $('autoStatus')
  let session
  purgeExpiredDrafts().catch(() => {})
  // Edits start immediately. Closing a tab can abort a pending IndexedDB
  // transaction, so warn only for the short interval before it commits.
  window.addEventListener('beforeunload', event => {
    if (!session?.pending) return
    event.preventDefault()
    event.returnValue = true
  })

  function sameView(s, view) {
    return s.views.get(view.cache) === s.latest && s.mode === view.mode
  }
  function rememberView(s, view) {
    // Don't retain an entire previous recommendation cache after switching.
    s.latest = {}
    s.views.set(view.cache, s.latest)
    s.mode = view.mode
  }
  function render() {
    const s = session
    panel.hidden = !s
    if (!s) {
      toggle.checked = false
      resume.hidden = clear.hidden = true
      status.textContent = ''
      return
    }
    const view = current()
    const ready = !!s.store && !s.conflict
    const when = s.store?.updated
    toggle.disabled = !ready || s.resetting
    toggle.checked = !!s.store && !s.store.disabled
    const here = sameView(s, view) && view.visible && view.selection?.size
    resume.hidden = !ready || !when || (here && !s.error)
    resume.disabled = !!s.pending || !view.library || s.reading
    clear.hidden = !ready || (!when && !s.pending)
    clear.disabled = s.resetting
    status.classList.toggle('warning', !!s.error)
    const text = s.error || (s.pending ? '正在保存…' :
      !ready ? '正在检查本机草稿…' :
      s.store.disabled ? '已关闭，此账号的选歌进度不会保存在本机。' :
      !when ? '勾选后加密保存在此浏览器，每个账号保留最近一份，30 天后过期。' :
      (here ? '已自动保存' : '有一份本机草稿') + ' · ' +
        new Date(when).toLocaleString('zh-CN', {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        }) + (here ? ' · 仅此浏览器' : ' · 新勾选会替换它'))
    if (text !== status.textContent) status.textContent = text
  }

  function fail(s, error, message) {
    if (error instanceof DraftConflict) {
      s.conflict = true
      s.error = '另一标签页已更改草稿，本页暂停自动保存。请先下载备份，再刷新登录。'
    } else s.error = message
  }

  function signIn(user, secret) {
    const previous = session
    session = user ? { user, tail: Promise.resolve(), views: new WeakMap() } : null
    // Allow an already initiated edit to finish under its original account.
    // It cannot update the new view or write to the next user's slot.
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

  // Coalesce rapid edits, start encryption immediately and keep transactions
  // ordered. A clear/disable must win even if an older write is in flight.
  function enqueue(s, action, message) {
    const token = s.pending = {}
    s.error = ''
    render()
    s.tail = s.tail.then(async () => {
      if (s.pending !== token || s.conflict) return
      await action(token)
    }).catch(error => {
      if (s.pending === token || error instanceof DraftConflict) fail(s, error, message)
    }).then(() => {
      if (s.pending !== token) return
      s.pending = null
      s.resetting = false
      if (session === s) render()
    })
  }
  function edited() {
    const s = session
    if (!s?.store || s.store.disabled || s.conflict || s.resetting) return
    const view = current()
    if (!view.visible || !view.selection) return
    if (!view.selection.size) {
      if (sameView(s, view)) reset(false, true)
      return
    }
    rememberView(s, view)
    const snapshot = serializeDraft({ user: s.user, ...view }).catch(() => null)
    enqueue(s, async token => {
      const text = await snapshot
      if (token !== s.pending) return
      if (!text) throw new Error()
      await s.store.save(text)
    }, '本次未能保存，请检查浏览器空间或下载草稿备份。')
  }

  function reset(disabled, unpicked = false) {
    const s = session
    s.resetting = !unpicked
    s.latest = s.mode = undefined
    enqueue(s, () => s.store.reset(disabled),
      '未能更新本机草稿，请重试。共用设备请清除此网站的浏览器数据。')
  }
  function confirmReset(disabled) {
    const s = session
    if (!s?.store || s.conflict) return
    const confirm = dialog(disabled ? '关闭自动保存' : '清除本机草稿',
      '<p>将删除当前账号在此浏览器的自动草稿。当前页面的勾选和已下载的文件会保留。</p>' +
      (disabled ? '<p>重新开启前，此账号不再自动保存。</p>' :
        '<p>下次修改选歌进度时，会再次自动保存。共用设备可关闭「自动保存」。</p>'),
      [['取消'], [disabled ? '关闭并清除' : '确认清除', () => {
        if (session !== s || confirm.aborted) return
        closeDialog()
        reset(disabled)
      }, 'primary']])
  }
  clear.onclick = () => confirmReset(false)
  toggle.onchange = () => {
    const s = session
    if (!s?.store || s.conflict) return
    toggle.checked = !s.store.disabled
    if (!s.store.disabled) return confirmReset(true)
    reset(false)
    s.tail.then(() => { if (s === session && !s.error) edited() })
  }

  resume.onclick = async () => {
    const s = session, view = current()
    if (!s?.store || s.reading || s.pending || !view.library || s.conflict) return
    s.reading = true
    render()
    const signal = dialog('继续选歌', '<p>正在本机解密并核对歌单…</p>', [['取消']])
    try {
      const file = await s.store.read()
      const draft = await readDraft({ file, user: s.user, playlists: view.library })
      if (session !== s || signal.aborted || view.library !== current().library) return
      closeDialog()
      s.error = ''
      restore(draft)
      rememberView(s, current())
    } catch (error) {
      if (session !== s || signal.aborted) return
      closeDialog()
      fail(s, error, '无法恢复，请检查来源歌单是否仍可用，或清除这份草稿。')
    } finally {
      s.reading = false
      if (session === s) render()
    }
  }
  return { signIn, render, edited, get ready() { return session?.ready } }
}
