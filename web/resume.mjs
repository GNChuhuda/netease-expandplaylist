import { accountTag, matchesAccount } from './drafts.mjs'
import { throwIfAborted, wait } from './expand.mjs'

const LIMIT = 10 * 1024 * 1024
const validId = id => Number.isSafeInteger(id) && id > 0
const count = n => Number.isSafeInteger(n) && n >= 0
const fields = (value, keys) => value && typeof value === 'object' &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

function check(valid) {
  if (!valid) throw new Error('续写计划格式无效，请选择拾音保存的续写文件并重新核对。')
}

function checkSize(size) {
  if (size > LIMIT) throw new Error('续写文件不能超过 10 MB。')
  check(validId(size))
}

function copyIds(ids, empty = false) {
  check(Array.isArray(ids) && (empty || ids.length > 0))
  const result = [...ids]
  check(result.every(validId) && new Set(result).size === result.length)
  return result
}

// This tag guards against a mistaken account switch. It cannot authenticate
// the file. Never import a name, visibility, write permission or progress.
export async function encodeResume({ user, id, songIds }) {
  check(validId(id))
  const record = { format: 'shiyin-resume', version: 1, id, songIds: copyIds(songIds) }
  record.owner = await accountTag(user)
  const text = JSON.stringify(record)
  checkSize(new Blob([text]).size)
  return text
}

export async function readResume({ user, file }) {
  checkSize(file?.size)
  const text = await file.text()
  check(typeof text === 'string')
  checkSize(new Blob([text]).size)
  let value
  try { value = JSON.parse(text) } catch { check(false) }
  check(fields(value, ['format', 'version', 'id', 'songIds', 'owner']) &&
    value.format === 'shiyin-resume' && value.version === 1 && validId(value.id) &&
    fields(value.owner, ['salt', 'digest']))
  const songIds = copyIds(value.songIds)
  if (!await matchesAccount(user, value.owner))
    throw new Error('续写文件与当前账号不匹配，请使用保存文件时的网易云账号。')
  return { id: value.id, songIds }
}

export async function inspectPlan({ api, id, songIds, signal }) {
  check(validId(id))
  const ordered = copyIds(songIds)
  throwIfAborted(signal)
  const target = await api('inspect', { id }, signal)
  throwIfAborted(signal)
  if (target?.id !== id || typeof target.name !== 'string' || !target.name.trim() ||
      target.name.length > 256 || ![true, false, null].includes(target.private) ||
      !Array.isArray(target.ids) || ![...target.ids].every(validId))
    throw new Error('无法确认目标歌单和已有曲目，请重新核对。')
  const present = new Set(target.ids)
  const missing = ordered.filter(key => !present.has(key))
  return {
    target: { id, name: target.name.trim(), private: target.private, count: target.ids.length },
    songIds: ordered, missing, existing: ordered.length - missing.length,
  }
}

// Call only after the user has confirmed the freshly inspected destination.
// The Worker independently checks ownership and actual membership for each
// write. A lost response is ambiguous. Never repeat a batch automatically.
export async function appendMissing({ api, plan, signal, delay = 500, onProgress = () => {} }) {
  let added = 0
  let written = 0
  try {
    const id = plan?.target?.id
    check(validId(id))
    const requested = new Set(copyIds(plan.songIds))
    const missing = copyIds(plan.missing, true)
    check(missing.every(key => requested.has(key)) && plan.existing === requested.size - missing.length)
    const total = missing.length
    const progress = () => onProgress({ done: written, total, label: '核对并追加缺失歌曲' })
    throwIfAborted(signal)
    progress()
    while (written < total) {
      if (written) await wait(delay, signal)
      throwIfAborted(signal)
      const ids = missing.slice(written, written + 100)
      const length = ids.length
      const reply = await api('append', { id, ids, confirm: true }, signal)
      if (reply?.id !== id || !count(reply.added) || !count(reply.skipped) ||
          reply.added + reply.skipped !== length) {
        throw Object.assign(new Error('本批追加结果未确认，请先重新核对目标歌单。'), { status: 502 })
      }
      added += reply.added
      written += length
      progress()
    }
    return { added, skipped: written - added }
  } catch (cause) {
    const error = new Error(cause?.message || '追加中断，请先重新核对目标歌单。')
    if (cause?.name === 'AbortError') error.name = 'AbortError'
    Object.assign(error, { written, added, status: cause?.status })
    throw error
  }
}
