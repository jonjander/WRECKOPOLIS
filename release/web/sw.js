// WRECKOPOLIS service worker (template: web/sw.js, generated into the web build by `node build.mjs --web`).
// App-shell cache: every release gets its own cache (VERSION = build number + content hash of the shell), filled at
// install. A new release installs in the background and WAITS: the page applies it at a safe moment (menus, never
// mid-event; src/update/Updater.js + src/platform/web.js) by posting {type:'skip-waiting'}, then reloads. The shell is
// one script bundle, so a running session never needs a file from another version (no mid-session cache-bust breakage).
// The soundtrack (music/) is streamed from the network (Range requests) and never cached here: too big.
const VERSION = '202611291003-3028021dd5aa';
const CACHE = 'wreck-shell-' + VERSION;
const SHELL = [
   "./",
   "assets/fonts/Bungee-Regular.ttf",
   "assets/fonts/RussoOne-Regular.ttf",
   "assets/fonts/Teko.ttf",
   "game.js?v=26cd110ed7",
   "icons/apple-touch-icon.png",
   "icons/favicon-32.png",
   "icons/icon-192.png",
   "icons/icon-512.png",
   "icons/maskable-512.png",
   "index.html",
   "manifest.webmanifest"
  ];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 'no-cache' revalidates with the server (ETag -> 304 reuses the copy the page just downloaded) but never takes a
    // stale HTTP-cached file from an older release
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'no-cache' })));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('wreck-shell-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;            // relays, STUN, fonts CDN...: never touched
  const scope = self.registration.scope;
  const rel = req.url.startsWith(scope) ? req.url.slice(scope.length) : null;
  if (rel === null || rel.startsWith('music/')) return;        // soundtrack: straight to the network (Range requests)
  if (req.mode === 'navigate') {
    // the game page itself (any ?query: test flags, ?updRejoin=CODE): the cached shell, network as a fallback
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match('index.html')) || (await cache.match('./')) || fetch(req);
    })());
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
    return fetch(req);
  })());
});
