// Local IndexedDB vault for rendered clips and full films.
// Stays 100% in the user's browser, caps at 8 items, and auto-clears after 24 hours.

const DB_NAME = 'roamframe-renders-v1'
const STORE = 'renders'
export const RENDER_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_SAVED_RENDERS = 8

// Fallback in-memory array when IndexedDB is unavailable (e.g. strict private browsing or Node tests)
let memoryFallback = []

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

export function formatRemainingTtl(expiresAt, now = Date.now()) {
  const ms = Math.max(0, expiresAt - now)
  const hours = Math.ceil(ms / 3600000)
  if (hours <= 1) {
    const mins = Math.max(1, Math.ceil(ms / 60000))
    return mins + 'm left'
  }
  return hours + 'h left'
}

export async function loadSavedRenders(now = Date.now()) {
  const db = await openDb()
  if (!db) {
    memoryFallback = memoryFallback.filter(r => r.expiresAt > now).sort((a, b) => b.createdAt - a.createdAt)
    return [...memoryFallback]
  }
  return new Promise(resolve => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const req = store.getAll()
    req.onsuccess = () => {
      const all = Array.isArray(req.result) ? req.result : []
      const valid = []
      for (const item of all) {
        if (!item?.expiresAt || item.expiresAt <= now) store.delete(item.id)
        else valid.push(item)
      }
      valid.sort((a, b) => b.createdAt - a.createdAt)
      while (valid.length > MAX_SAVED_RENDERS) {
        const dropped = valid.pop()
        store.delete(dropped.id)
      }
      tx.oncomplete = () => { db.close(); resolve(valid) }
      tx.onerror = () => { db.close(); resolve(valid) }
    }
    req.onerror = () => { db.close(); resolve([]) }
  })
}

export async function saveRenderedFilm(entry, now = Date.now()) {
  const record = {
    id: entry.id || `${now}-${Math.random().toString(36).slice(2, 8)}`,
    title: entry.title,
    year: entry.year || '',
    kmText: entry.kmText || '',
    daysText: entry.daysText || '',
    filename: entry.filename,
    kind: entry.kind,
    spec: entry.spec,
    sizeBytes: entry.videoBlob.size,
    createdAt: now,
    expiresAt: now + RENDER_TTL_MS,
    thumbBlob: entry.thumbBlob || null,
    posterBlob: entry.posterBlob || null,
    videoBlob: entry.videoBlob
  }
  const db = await openDb()
  if (!db) {
    memoryFallback = [record, ...memoryFallback.filter(r => r.expiresAt > now)].slice(0, MAX_SAVED_RENDERS)
    return record
  }
  await new Promise(resolve => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(record)
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); resolve() }
  })
  await loadSavedRenders(now)
  return record
}

export async function deleteSavedRender(id) {
  const db = await openDb()
  if (!db) {
    memoryFallback = memoryFallback.filter(r => r.id !== id)
    return
  }
  await new Promise(resolve => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(id)
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); resolve() }
  })
}

export async function clearAllSavedRenders() {
  memoryFallback = []
  const db = await openDb()
  if (!db) return
  await new Promise(resolve => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).clear()
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); resolve() }
  })
}
