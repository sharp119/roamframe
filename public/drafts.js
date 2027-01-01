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
      if (operation === 'save') store.put({text:value,expires:now+86400000},'last')
      else if (operation === 'delete') store.delete('last')
      else {
        const request = store.get('last')
        request.onsuccess = () => {
          const record = request.result
          if (record?.expires > now) result = operation === 'load' ? record.text : true
          else if (record) store.delete('last')
        }
      }
    })
  } finally { db.close() }
}
