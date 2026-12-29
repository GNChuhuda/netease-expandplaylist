import { Failure, check, validId, verified } from './checks.mjs'

// Only ordinary playlists with a confirmed owner. Missing specialType is
// not evidence that the target is editable (e.g. a system-managed list).
export function appendable(playlist, uid) {
  const owners = [playlist?.userId, playlist?.creator?.userId].filter(id => id != null)
  return validId(playlist?.id) && owners.length > 0 &&
    owners.every(id => validId(id) && Number(id) === Number(uid)) &&
    [0, '0'].includes(playlist.specialType) &&
    (playlist.subscribed == null || [false, 0, '0'].includes(playlist.subscribed))
}

async function inspect(get, uid, id) {
  const { playlist } = await get('playlist_detail', { id })
  check(appendable(playlist, uid) && Number(playlist.id) === id, 403,
    '只能追加到当前账号创建的普通歌单，请重新选择。')
  const { trackIds, trackCount, privacy } = playlist
  const name = typeof playlist.name === 'string' ? playlist.name.trim().slice(0, 256) : ''
  verified(name && Array.isArray(trackIds) &&
    (trackCount === 0 || trackCount === '0' || validId(trackCount)) &&
    Number(trackCount) === trackIds.length && trackIds.every(track => validId(track?.id)),
    '未能完整读取目标歌单，请重新核对。')
  const visibility = [10, '10'].includes(privacy) ? true : [0, '0'].includes(privacy) ? false : null
  return { id, name, private: visibility, ids: trackIds.map(track => Number(track.id)) }
}

// The browser can propose IDs, never an owner, operation, or list of songs
// to skip. Check the current account and a complete upstream snapshot before
// every batch, including the first batch after a resume or a new sign-in.
export async function transfer(method, input, get, uid, target) {
  const writing = method === 'append'
  check(validId(input.id) && Object.keys(input).length === (writing ? 3 : 1))
  const id = Number(input.id)
  if (writing) {
    check(input.confirm === true && Array.isArray(input.ids) &&
      input.ids.length > 0 && input.ids.length <= 100 && input.ids.every(validId))
    check(target?.id === id, 403, '请先核对目标歌单，再确认追加。')
  }
  const { data } = await get('login_status')
  const account = data?.profile?.userId
  check(validId(account) && Number(account) === Number(uid), 401, '登录信息已变更，请重新扫码。')
  const current = await inspect(get, uid, id)
  if (!writing) return current

  check(current.private === target.private, 403, '目标歌单可见范围已变化，请重新核对。')
  const requested = [...new Set(input.ids.map(Number))]
  const existing = new Set(current.ids)
  const missing = requested.filter(key => !existing.has(key))
  if (missing.length) {
    try {
      // Exactly one upstream write. A response can be lost after partial or
      // complete success, so never retry the write or infer a confirmed count.
      await get('playlist_tracks', { op: 'add', pid: id, tracks: missing.join(',') })
      const actual = new Set((await inspect(get, uid, id)).ids)
      verified(requested.every(key => actual.has(key)))
    } catch (error) {
      const status = error instanceof Failure && [401, 429].includes(error.status) ? error.status : 502
      throw new Failure(status, '本批写入结果未确认，请先核对目标歌单，避免重复提交。')
    }
  }
  return { id, added: missing.length, skipped: requested.length - missing.length }
}
