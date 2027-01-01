// The build prepends an explicit static asset list and content version.
const prefix = 'roamframe-shell-'
const cacheName = prefix + version
const urls = new Set(files.map(file=>new URL(file,self.registration.scope).href))
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(cacheName).then(cache=>cache.addAll(files)))
})
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(
    keys.filter(key=>key.startsWith(prefix) && key!==cacheName).map(key=>caches.delete(key))
  )).then(()=>self.clients.claim()))
})
self.addEventListener('fetch',event=>{
  const url = new URL(event.request.url)
  url.search = ''
  if (event.request.method !== 'GET' || !urls.has(url.href)) return
  event.respondWith(caches.open(cacheName).then(async cache=>{
    const saved = await cache.match(url.href)
    if (event.request.mode === 'navigate') {
      try { const response = await fetch(event.request); if (response.ok) return response } catch {}
    }
    return saved || fetch(event.request)
  }))
})
