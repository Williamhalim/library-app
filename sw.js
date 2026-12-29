// Keeps the app itself available offline. Notes live in IndexedDB, not here.
const CACHE = 'library-v1';   // change this number whenever you edit the app
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png',
  ...['app', 'backup', 'db', 'format', 'github', 'merge', 'query', 'sync'].map(f => `js/${f}.js`),
  ...['marked', 'purify', 'fflate'].map(f => `vendor/${f}.js`)];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE)
  .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k.startsWith('library-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
