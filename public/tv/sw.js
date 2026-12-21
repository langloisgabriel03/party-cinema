/* Offline copy for the TV page only (scope /tv/) -- the app's own /sw.js stays cache-free.
 * Network first for our own files, so a new deploy always wins; the saved copy is only used
 * when the restaurant Wi-Fi is down. Posters and photos are cache first. */
const CACHE = 'party-cinema-tv-v1'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

async function keep(key, response) {
  if (response.ok || response.type === 'opaque') {
    const cache = await caches.open(CACHE)
    await cache.put(key, response.clone())
  }
  return response
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  if (request.destination === 'image') {
    event.respondWith(
      caches.match(request.url).then((hit) => hit || fetch(request).then((res) => keep(request.url, res)))
    )
  } else if (new URL(request.url).origin === self.location.origin) {
    event.respondWith(
      fetch(request)
        .then((res) => keep(request.url, res))
        .catch(async () => (await caches.match(request.url)) || Response.error())
    )
  }
})
