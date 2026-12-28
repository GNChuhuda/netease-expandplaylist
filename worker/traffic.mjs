// A best-effort burst guard local to one Worker instance. No persistent store,
// cookies, login details or raw addresses are used as keys. The salt and
// counters rotate together. This is separate from session authorization.
const encoder = new TextEncoder()
let bucket

async function fingerprint(salt, value) {
  const bytes = encoder.encode(value)
  const data = new Uint8Array(salt.length + bytes.length)
  data.set(salt)
  data.set(bytes, salt.length)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return new DataView(hash).getBigUint64(0)
}

function consume(counters, id, max) {
  const current = counters.get(id) || 0
  if (current >= max || (!current && counters.size >= 8192)) return false
  counters.set(id, current + 1)
  return true
}

export async function allowRequest(method, headers, tab) {
  if (method !== 'qr' && method !== 'check') return true
  const minute = Math.floor(Date.now() / 60000)
  if (minute !== bucket?.minute) {
    bucket = {
      minute,
      salt: crypto.getRandomValues(new Uint8Array(16)),
      counters: new Map(),
      qr: 0,
      check: 0,
    }
  }
  const window = bucket
  const qr = method === 'qr'
  if (window[method] >= (qr ? 600 : 18000)) return false
  const address = headers.get('cf-connecting-ip')
  if (address && address.length < 64) {
    const ipId = await fingerprint(window.salt, method + '/ip/' + address)
    if (!consume(window.counters, ipId, qr ? 18 : 450)) return false
  }
  const tabId = await fingerprint(window.salt, method + '/tab/' + tab)
  if (!consume(window.counters, tabId, qr ? 6 : 45)) return false
  window[method] += 1
  return true
}
