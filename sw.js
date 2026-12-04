// Service Worker: cacht App und Samples, damit Drone offline läuft.
// Bei Änderungen an Dateien VERSION erhöhen, damit neu geladen wird.
const VERSION = 'drone-v6';
const SHELL = [
  './',
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'js/app.js',
  'js/granular.js',
  'js/steady.js',
  'js/pitch.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'media/keepawake.mp4',
  'samples/samples.json',
  'fonts/imfell-regular.woff2',
  'fonts/imfell-italic.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL);
    const man = await (await fetch('samples/samples.json', { cache: 'no-store' })).json();
    await c.addAll(man.samples.map((s) => 'samples/' + s.file));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== 'drone-user') await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // Cache zuerst (offline), im Hintergrund aktualisieren
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then((r) => {
      if (r.ok && r.status === 200 && !req.headers.has('range')) c.put(req, r.clone());
      return r;
    }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || (req.mode === 'navigate' ? c.match('index.html') : Response.error());
  })());
});
