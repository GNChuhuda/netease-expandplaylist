// The Worker supplies a distinct secret for the authenticated account. Keep
// the non-extractable key in this tab. Neither the ID nor a hash of a guessable
// user ID is used to address records on the shared github.io origin.
const DATABASE = 'shiyin-local-drafts'
const STORE = 'drafts'
const lifetime = 30 * 86400000
const encoder = new TextEncoder()
const expired = row => row?.updated <= Date.now() - lifetime

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    let closed = false
    const fail = () => {
      closed = true
      clearTimeout(timer)
      reject(new Error('本机存储不可用'))
    }
    const timer = setTimeout(fail, 4000)
    request.onblocked = request.onerror = fail
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE).createIndex('updated', 'updated')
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

// Delete expired ciphertext without reading or decrypting other accounts.
// A disabled preference has no updated field and is not in the index.
export async function purgeExpiredDrafts() {
  const db = await connect()
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      const request = store.index('updated').openKeyCursor(IDBKeyRange.upperBound(Date.now() - lifetime))
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        store.delete(cursor.primaryKey)
        cursor.continue()
      }
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

export class DraftConflict extends Error {}

export async function openAutoDraft(secret) {
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret))
    throw new Error('自动保存暂不可用')
  const bytes = Uint8Array.from(secret.match(/../g), part => parseInt(part, 16))
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const slot = await crypto.subtle.digest('SHA-256', bytes)
  bytes.fill(0)
  const db = await connect()
  let current
  function params({ iv, updated, revision }) {
    return { name: 'AES-GCM', iv, additionalData: encoder.encode(
      JSON.stringify(['shiyin-local-v1', updated, revision])) }
  }
  // Compare and replace in a single transaction. A stale tab may not
  // overwrite a more recent edit, restore a deleted draft, or undo opt-out.
  function transact(action, replacement) {
    return new Promise((resolve, reject) => {
      const write = action === 'replace'
      const tx = db.transaction(STORE, write ? 'readwrite' : 'readonly')
      const store = tx.objectStore(STORE)
      const request = store.get(slot)
      let conflict = false
      request.onsuccess = () => {
        if (action !== 'init' && request.result?.revision !== current?.revision) {
          conflict = true
          tx.abort()
          return
        }
        if (write) {
          if (replacement) store.put(replacement, slot)
          else store.delete(slot)
        }
      }
      tx.onabort = () => reject(conflict ? new DraftConflict() : tx.error)
      tx.oncomplete = () => {
        current = write ? replacement : request.result
        resolve(current)
      }
    })
  }
  try { await transact('init') } catch (error) { db.close(); throw error }
  return {
    get updated() {
      return Number.isSafeInteger(current?.updated) && !expired(current) ? current.updated : undefined
    },
    get disabled() { return current?.disabled === true },
    async read() {
      const row = await transact('read')
      if (!row?.updated || expired(row)) throw new Error('草稿已过期')
      const data = await crypto.subtle.decrypt(params(row), key, row.data)
      return new Blob([data])
    },
    async save(text) {
      if (this.disabled) throw new DraftConflict()
      const row = { updated: Date.now(), revision: crypto.randomUUID(),
        iv: crypto.getRandomValues(new Uint8Array(12)) }
      row.data = await crypto.subtle.encrypt(params(row), key, encoder.encode(text))
      await transact('replace', row)
    },
    async reset(disabled = false) {
      await transact('replace', disabled ? { disabled: true, revision: crypto.randomUUID() } : undefined)
    },
    close() { db.close() },
  }
}
