// 离线缓存：第一次打开后，没网也能用（包括人物识别模型）
const V = 'zsy-filter-v3';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'analyze.js', 'filters.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'lib/vision_bundle.js', 'lib/wasm/vision_wasm_internal.js', 'lib/wasm/vision_wasm_internal.wasm', 'models/selfie_segmenter.tflite', 'models/face_detector.tflite'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('zsy-filter-') && k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok && new URL(e.request.url).origin === location.origin) { const cp = r.clone(); caches.open(V).then(c => c.put(e.request, cp)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
