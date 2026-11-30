// Offline shell: the network always wins; without it, pages opened before are served from this device.
// Nothing from /api or the realtime connection is ever cached: document text lives in IndexedDB only.
const CACHE = 'shell-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/_next/static/')) {
    e.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
  } else if (request.mode === 'navigate') {
    // a gateway error page is as useless as no answer
    const fromCache = () => caches.match(url.pathname).then((hit) => hit ?? Response.error());
    e.respondWith(fetch(request).then((r) => (r.status >= 502 && r.status <= 504 ? fromCache() : r), fromCache));
  }
});
