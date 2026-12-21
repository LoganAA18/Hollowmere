// Minimal service worker so the game can be installed to a phone's home screen.
// Network first (the game needs the server anyway), cached shell as a fallback.
const CACHE = 'hollowmere-v49';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'engine/sfx.js', ...['hit','crit','hurt','miss','heal','skill','victory','defeat','levelup','coin','bite','clink'].map(n => `sfx/${n}.mp3`), 'manifest.webmanifest', 'icon.svg'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.includes('/api/') || url.pathname.endsWith('/ws')) return;
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request)));
});
