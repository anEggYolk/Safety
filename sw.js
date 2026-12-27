// Keeps the app working offline, and adds the two headers that let the browser
// use several CPU cores for the models (GitHub Pages can't set headers itself).
const CACHE = 'app-v1';
const FILES = ['./', 'style.css', 'models.json', 'manifest.webmanifest', 'js/app.js', 'js/camera.js', 'js/computer.js', 'js/features.js', 'js/game.js',
  'js/glasses.js', 'js/models.js', 'js/rules.js', 'js/turn.js', 'js/vision.js', 'js/worker.js', 'fonts/besley.woff2',
  'fonts/hanken-grotesk.woff2', 'icons/icon-192.png', 'vendor/ort/ort.wasm.min.mjs',
  'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/ort/ort-wasm-simd-threaded.wasm'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function isolate(response) {
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function respond(request) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh.ok) await cache.put(request, fresh.clone());
    return isolate(fresh);
  } catch (error) {
    const saved = await cache.match(request, { ignoreSearch: true });
    if (saved) return isolate(saved);
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'GET' && new URL(request.url).origin === location.origin) event.respondWith(respond(request));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(([page]) =>
    (page ? page.focus() : self.clients.openWindow('./'))));
});
