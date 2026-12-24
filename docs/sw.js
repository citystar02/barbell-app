// Offline support. Network first so updates show up; cache when offline or slow.
// Only ever touches caches with our own prefix: a github.io origin is shared between repos.
const PREFIX = 'barbell-cache-';
const CACHE = PREFIX + 'v3';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './plan.js', './manifest.json',
  './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png',
  './icons/icon-maskable-512.png'];
const SLOW_MS = 2500;

self.addEventListener('install', e => {
  // Past the HTTP cache, or a new version could be filled with files from the old one.
  const fresh = ASSETS.map(url => new Request(url, { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const network = fetch(request, { cache: 'no-cache' }).then(async res => {
    if (res.ok) await (await caches.open(CACHE)).put(request, res.clone());
    return res;
  });
  e.waitUntil(network.catch(() => {}));
  e.respondWith((async () => {
    const cached = await (await caches.open(CACHE)).match(request, { ignoreSearch: true });
    if (!cached) return network;
    const slow = new Promise(r => setTimeout(r, SLOW_MS, cached));
    return Promise.race([network.catch(() => cached), slow]);
  })());
});
