const CACHE_NAME = 'crypto-tax-shell-v14'
const SHELL_ASSETS = ['/manifest.json', '/icon-192.png', '/icon-512.png', '/offline.html']

// Fetch con timeout: dopo lunga inattività di rete o servizio una navigazione
// può restare appesa a lungo. Senza timeout il browser mostra schermo bianco
// invece del fallback offline.html.
function fetchWithTimeout(request, ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer))
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)

  // Mai cache: API e dati live (saldi, prezzi, transazioni)
  if (url.pathname.startsWith('/api/')) return

  // Static assets Next.js: cache-first (immutabili, hash nel nome file).
  // Non cacheare risposte errore: un chunk può rispondere 503 durante un
  // riavvio e trasformare un errore temporaneo in ChunkLoadError persistente.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((res) => {
        if (res.ok) {
          const clone = res.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone))
        }
        return res
      }))
    )
    return
  }

  // Navigazione: network-first con timeout breve (10s) + un retry (istanza
  // che si sta risvegliando può essere lenta ma rispondere entro pochi
  // secondi al secondo tentativo), poi fallback a offline.html che si
  // ricarica da solo appena il server torna raggiungibile
  if (request.mode === 'navigate') {
    event.respondWith(
      fetchWithTimeout(request, 10000)
        .catch(() => fetchWithTimeout(request, 10000))
        .catch(() => caches.match('/offline.html'))
    )
    return
  }
})

// Notifiche push delle posizioni: payload cifrato {t: titolo, b: testo, u: pagina da aprire}.
self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { data = { b: event.data ? event.data.text() : '' } }
  const url = typeof data.u === 'string' && data.u.startsWith('/') ? data.u : '/dashboard'
  event.waitUntil(self.registration.showNotification(data.t || 'Cryptotax', {
    body: data.b || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url },
    tag: data.tag || undefined,
  }))
})

// Il tocco apre (o porta in primo piano) l'app sulla posizione indicata.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL((event.notification.data && event.notification.data.url) || '/dashboard', self.location.origin).href
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    for (const client of clients) {
      if ('focus' in client) {
        return client.focus().then((c) => ('navigate' in c ? c.navigate(target) : c)).catch(() => self.clients.openWindow(target))
      }
    }
    return self.clients.openWindow(target)
  }))
})
