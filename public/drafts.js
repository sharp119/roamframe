// One optional recovery slot per browser. Never put photos or audio in this store.
export async function draftSlot(operation,value,now = Date.now()) {
  const db = await new Promise((resolve,reject)=>{
    const open = indexedDB.open('roamframe-recovery',1)
    open.onupgradeneeded = () => open.result.createObjectStore('drafts')
    open.onsuccess = () => resolve(open.result)
    open.onerror = open.onblocked = () => reject(new Error('Storage unavailable'))
  })
  try {
    return await new Promise((resolve,reject)=>{
      const tx = db.transaction('drafts','readwrite')
      const store = tx.objectStore('drafts')
      let result
      tx.oncomplete = () => resolve(result)
      tx.onabort = tx.onerror = () => reject(new Error('Storage unavailable'))
      if (operation === 'save') {
        store.put(value,'last')
        store.put(now+86400000,'expires')
      } else if (operation === 'delete') store.clear()
      else {
        // Checking expiry must not deserialize a large journey every minute.
        const expiry = store.get('expires')
        expiry.onsuccess = () => {
          if (expiry.result > now) {
            if (operation === 'load') {
              const request = store.get('last')
              request.onsuccess = () => { result = request.result }
            } else result = true
          } else if (expiry.result !== undefined) store.clear()
        }
      }
    })
  } finally { db.close() }
}
