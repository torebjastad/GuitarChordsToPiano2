// Offline support: app files are served network-first (so updates land
// immediately) with the cache as fallback; fonts are cached as they load.
const CACHE = 'legato-v32';
// piano recordings never change: kept across app updates and served from the cache first
const SAMPLES = 'legato-samples-v1';
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/account.js',
  'js/app.js',
  'js/art.js',
  'js/audio.js',
  'js/chord-detect.js',
  'js/config.js',
  'js/cloud.js',
  'js/demo.js',
  'js/icons.js',
  'js/importer.js',
  'js/keyboard.js',
  'js/library.js',
  'js/listen.js',
  'js/listen-worker.js',
  'js/lyrics.js',
  'js/meter.js',
  'js/mic-worklet.js',
  'js/music.js',
  'js/parser.js',
  'js/piano.js',
  'js/piano-worker.js',
  'js/player.js',
  'js/public.js',
  'js/search-history.js',
  'js/store.js',
  'js/ug-extract.js',
  'js/ui.js',
  'js/voicing.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== SAMPLES).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.includes('/api/')) return; // never cache imports
  const isFont = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (url.origin !== location.origin && !isFont) return;

  if (url.pathname.includes('/samples/')) {
    e.respondWith(
      caches.open(SAMPLES).then((c) =>
        c.match(req).then(
          (hit) =>
            hit ||
            fetch(req).then((res) => {
              if (res.ok) c.put(req, res.clone());
              return res;
            }),
        ),
      ),
    );
    return;
  }

  if (isFont) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
            return res;
          }),
      ),
    );
    return;
  }

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('index.html'))),
  );
});
