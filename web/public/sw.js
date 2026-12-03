// Receives things shared to Toss from the Android share menu. The share
// arrives as a POST to /share; we keep the files (and any text or link) in a
// private cache on this device, then open the app, which picks them up and
// clears the cache. Nothing here is sent anywhere. No offline caching.
const SHARE_CACHE = 'toss-share'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'POST' || url.pathname !== '/share') return
  event.respondWith(receive(event.request))
})

async function receive(request) {
  try {
    const form = await request.formData()
    await caches.delete(SHARE_CACHE)
    const cache = await caches.open(SHARE_CACHE)
    let i = 0
    for (const file of form.getAll('files')) {
      if (!(file instanceof File)) continue
      await cache.put(`/share/file/${i++}`, new Response(file, {
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Name': encodeURIComponent(file.name) },
      }))
    }
    // Apps share links in different fields; keep whichever are there, without repeats.
    const parts = []
    for (const key of ['title', 'text', 'url']) {
      const v = form.get(key)
      if (typeof v === 'string' && v.trim() && !parts.some((p) => p.includes(v.trim()))) parts.push(v.trim())
    }
    if (parts.length) await cache.put('/share/text', new Response(parts.join('\n')))
  } catch {
    // A share we could not read still opens the app.
  }
  return Response.redirect('/?shared=1', 303)
}
