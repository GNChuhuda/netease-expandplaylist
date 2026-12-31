// Version 1 used the account slot for a single encrypted draft or its opt-out.
// Version 2 keeps that slot and indexes small, separately encrypted summaries
// by [account slot, opaque playlist token]. Only a selected body is loaded.
const DATABASE = 'shiyin-local-drafts'
const STORE = 'drafts'
const BODIES = 'bodies'
const lifetime = 30 * 86400000
const encoder = new TextEncoder()
const expired = row => !Number.isSafeInteger(row?.updated) || row.updated <= Date.now() - lifetime

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 2)
    let closed = false
    const fail = () => {
      closed = true
      clearTimeout(timer)
      reject(new Error('本机存储不可用'))
    }
    const timer = setTimeout(fail, 4000)
    request.onblocked = request.onerror = fail
    request.onupgradeneeded = event => {
      const db = request.result
      if (event.oldVersion < 1) db.createObjectStore(STORE).createIndex('updated', 'updated')
      db.createObjectStore(BODIES)
    }
    request.onsuccess = () => {
      clearTimeout(timer)
      const db = request.result
      if (closed) return db.close()
      db.onversionchange = () => db.close()
      resolve(db)
    }
  })
}

export class DraftConflict extends Error {}

// Keep the comparison and both writes in one transaction. Do all Web Crypto
// outside it, otherwise the browser can commit before the promise resumes.
function transaction(db, mode, execute) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, BODIES], mode)
    let error
    const conflict = () => {
      error = new DraftConflict()
      tx.abort()
    }
    tx.onabort = () => reject(error || tx.error)
    tx.oncomplete = () => resolve()
    execute(tx.objectStore(STORE), tx.objectStore(BODIES), conflict)
  })
}

export async function purgeExpiredDrafts() {
  const db = await connect()
  try {
    await transaction(db, 'readwrite', (store, bodies) => {
      const request = store.index('updated').openKeyCursor(IDBKeyRange.upperBound(Date.now() - lifetime))
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        store.delete(cursor.primaryKey)
        bodies.delete(cursor.primaryKey)
        cursor.continue()
      }
    })
  } finally { db.close() }
}

// This identity exists only in memory. A rename, a changed weight or a
// different selection is a change to a draft, not a new source.
function identity({ mode, sourceIds, operation }) {
  const fusion = mode === 'fusion'
  if (!Array.isArray(sourceIds) || !sourceIds.every(n => Number.isSafeInteger(n) && n > 0) ||
      (fusion ? sourceIds.length < 2 || !['mix','weighted'].includes(operation)
        : sourceIds.length !== 1 || !['custom','discover'].includes(mode))) return null
  return JSON.stringify([mode, fusion ? operation : null, sourceIds])
}

export function draftId({ mode, source }) {
  const fusion = source?.fusion
  return identity({ mode, operation: fusion?.operation,
    sourceIds: (fusion?.sources || [source]).map(item => Number(item?.id)) })
}

function summary(value) {
  if (!identity(value) || !value.selectedIds?.length) throw new Error('无效的选歌草稿')
  const { mode, operation, sourceIds, name, number } = value
  return { mode, operation, sourceIds, name, number, selectedCount: value.selectedIds.length }
}

export async function openAutoDraft(secret) {
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret))
    throw new Error('自动保存暂不可用')
  const bytes = Uint8Array.from(secret.match(/../g), part => parseInt(part, 16))
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const slot = await crypto.subtle.digest('SHA-256', bytes)
  const base = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey'])
  bytes.fill(0)
  const indexKey = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: slot, info: encoder.encode('shiyin-draft-index-v2'),
  }, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'])
  async function tokenFor(id) {
    const token = await crypto.subtle.sign('HMAC', indexKey, encoder.encode(id))
    return btoa(String.fromCharCode(...new Uint8Array(token)))
  }
  const range = IDBKeyRange.bound([slot], [slot, []])
  const db = await connect()
  const entries = new Map()
  let preference
  function params(iv, { updated, revision }, token, part) {
    const context = token ? ['shiyin-local-v2', token, part, updated, revision]
      : ['shiyin-local-v1', updated, revision]
    return { name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify(context)) }
  }
  async function seal(text, stamp, token, part) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(params(iv, stamp, token, part), key, encoder.encode(text))
    return { iv, data }
  }
  async function index(row, token) {
    if (expired(row)) return
    const { updated, revision } = row
    try {
      const raw = await crypto.subtle.decrypt(params(row.iv, row, token, 'summary'), key, row.data)
      const value = JSON.parse(new TextDecoder().decode(raw))
      const info = token ? value : summary(value)
      const id = identity(info)
      if (!id || (token && await tokenFor(id) !== token)) throw new Error()
      entries.set(id, { ...info, id, updated, revision, token })
    } catch {
      // Isolate a damaged entry. Leave it available for explicit removal.
      const id = 'invalid:' + (token || 'legacy')
      entries.set(id, { id, updated, revision, token, damaged: true })
    }
  }

  try {
    let account, keys, headers
    await transaction(db, 'readonly', store => {
      account = store.get(slot)
      keys = store.getAllKeys(range)
      headers = store.getAll(range)
    })
    if (account.result?.disabled !== undefined) preference = account.result
    // No migration writes on login. The old draft is promoted atomically on
    // its first edit. Saving a different playlist leaves its lifetime intact.
    if (account.result?.data) await index(account.result)
    await Promise.all(headers.result.map((row, i) => index(row, keys.result[i][1])))
  } catch (error) { db.close(); throw error }

  // Some browsers round Date.now(). Break ties within a run of edits so
  // the quick resume button always selects the last one after a reload.
  let lastWrite = 0
  for (const entry of entries.values()) {
    if (!entry.damaged && entry.updated <= Date.now()) lastWrite = Math.max(lastWrite, entry.updated)
  }

  // An opt-out invalidates all prior tabs. Otherwise compare just this
  // playlist's revision so two tabs can independently edit A and B.
  async function access(entry, token, action, replacement) {
    const address = [slot, token]
    const legacy = entry && !entry.token
    let result
    await transaction(db, action === 'read' ? 'readonly' : 'readwrite', (store, bodies, conflict) => {
      const account = store.get(slot)
      const previous = store.get(address)
      previous.onsuccess = () => {
        const pref = account.result?.disabled !== undefined ? account.result : undefined
        if (pref?.disabled || pref?.revision !== preference?.revision ||
          (legacy ? previous.result || account.result?.revision !== entry.revision
            : previous.result?.revision !== entry?.revision)) return conflict()
        if (action === 'read') {
          result = legacy ? account : bodies.get(address)
          return
        }
        if (legacy) store.delete(slot)
        if (replacement) {
          store.put(replacement.header, address)
          bodies.put(replacement.body, address)
        } else {
          store.delete(address)
          bodies.delete(address)
        }
      }
    })
    return result?.result
  }

  function lookup(id) {
    const entry = entries.get(id)
    if (!entry || expired(entry)) throw new Error('草稿已过期或不存在')
    return entry
  }
  return {
    list() {
      return [...entries.values()].filter(entry => !expired(entry)).sort((a, b) => b.updated - a.updated)
    },
    get disabled() { return preference?.disabled === true },
    async read(id) {
      const entry = lookup(id)
      if (entry.damaged) throw new Error('无法读取草稿')
      const row = await access(entry, entry.token || await tokenFor(id), 'read')
      const raw = await crypto.subtle.decrypt(params(row.iv, entry, entry.token, 'body'), key, row.data)
      return new Blob([raw])
    },
    async save(text) {
      if (this.disabled) throw new DraftConflict()
      const info = summary(JSON.parse(text))
      const id = identity(info)
      const previous = entries.get(id)
      const token = previous?.token || await tokenFor(id)
      lastWrite = Math.max(Date.now(), lastWrite + 1)
      const stamp = { updated: lastWrite, revision: crypto.randomUUID() }
      const [header, body] = await Promise.all([
        seal(JSON.stringify(info), stamp, token, 'summary'), seal(text, stamp, token, 'body'),
      ])
      await access(previous, token, 'save', { header: { ...stamp, ...header }, body })
      entries.set(id, { ...info, ...stamp, id, token })
    },
    async remove(id) {
      const entry = lookup(id)
      await access(entry, entry.token || await tokenFor(id), 'remove')
      entries.delete(id)
    },
    async setDisabled(disabled) {
      if (this.disabled === disabled) return
      const next = { disabled, revision: crypto.randomUUID() }
      await transaction(db, 'readwrite', (store, bodies, conflict) => {
        const account = store.get(slot)
        account.onsuccess = () => {
          const pref = account.result?.disabled !== undefined ? account.result : undefined
          if (pref?.revision !== preference?.revision) return conflict()
          store.put(next, slot)
          store.delete(range)
          bodies.delete(range)
        }
      })
      preference = next
      entries.clear()
    },
    close() { db.close() },
  }
}
