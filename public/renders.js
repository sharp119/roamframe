// Local IndexedDB vault for rendered clips and full films.
// Stays 100% in the user's browser, caps at 8 items, and prunes expired items on access.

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
      req.onblocked = req.onerror = () => resolve(null)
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

// Request success can still be followed by a failed commit (for example, quota).
async function withStore(db, run) {
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.oncomplete = () => resolve()
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('Local storage unavailable'))
      run(tx.objectStore(STORE))
    })
  } finally {
    db.close()
  }
}

export async function loadSavedRenders(now = Date.now()) {
  const db = await openDb()
  memoryFallback = memoryFallback.filter(r => r.expiresAt > now)
  const items = [...memoryFallback]
  if (db) {
    await withStore(db, store => {
      const req = store.getAll()
      req.onsuccess = () => {
        const valid = req.result.sort((a, b) => b.createdAt - a.createdAt)
        let kept = 0
        for (const item of valid) {
          if (!(item.expiresAt > now) || kept >= MAX_SAVED_RENDERS) store.delete(item.id)
          else { items.push(item); kept++ }
        }
      }
    })
  }
  return items.sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_SAVED_RENDERS)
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
    mapStyle: entry.mapStyle,
    imageryYear: entry.imageryYear,
    sizeBytes: entry.videoBlob.size,
    createdAt: now,
    expiresAt: now + RENDER_TTL_MS,
    thumbBlob: entry.thumbBlob || null,
    posterBlob: entry.posterBlob || null,
    clipPoster: entry.kind === '5s HD preview',
    videoBlob: entry.videoBlob
  }
  const db = await openDb()
  if (db) {
    try {
      await withStore(db, store => store.put(record))
      return { ...record, persisted: true }
    } catch {
      // Keep a downloadable copy for this tab if persistence was denied.
    }
  }
  record.persisted = false
  memoryFallback = [record, ...memoryFallback.filter(r => r.expiresAt > now)].slice(0, MAX_SAVED_RENDERS)
  return record
}

export async function deleteSavedRender(id) {
  memoryFallback = memoryFallback.filter(r => r.id !== id)
  const db = await openDb()
  if (db) await withStore(db, store => store.delete(id))
}

export async function clearAllSavedRenders() {
  memoryFallback = []
  const db = await openDb()
  if (db) await withStore(db, store => store.clear())
}
