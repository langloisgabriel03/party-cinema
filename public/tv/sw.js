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

/* The page itself is always asked for afresh: an old one names files a deploy has removed.
 * A file that is gone (404) comes from the saved copy, just like when the Wi-Fi is down. */
async function ownFile(request) {
  let response
  try {
    response = await (request.mode === 'navigate' ? fetch(request.url, { cache: 'no-cache' }) : fetch(request))
  } catch {
    // Offline.
  }
  if (response?.ok) return keep(request.url, response)
  return (await caches.match(request.url)) || response || Response.error()
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  if (request.destination === 'image') {
    event.respondWith(
      caches.match(request.url).then((hit) => hit || fetch(request).then((res) => keep(request.url, res)))
    )
  } else if (new URL(request.url).origin === self.location.origin) {
    event.respondWith(ownFile(request))
  }
})
