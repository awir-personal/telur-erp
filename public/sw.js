// Service worker minimal: membuat app bisa di-install & membuka tampilan terakhir saat sinyal hilang.
// Data (/api) TIDAK PERNAH di-cache, supaya angka keuangan selalu langsung dari server.
const CACHE = 'telur-erp-shell-v2';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon-192.png']))); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return;
  // Halaman: jaringan dulu, cadangan cache. Aset ber-hash: cache dulu.
  if (e.request.mode === 'navigate') {
    // Hanya simpan cadangan shell saat benar-benar membuka '/' (root). Halaman statis lain (mis. /panduan-telur-erp.html)
    // TIDAK boleh menimpa cache shell, supaya mode offline tetap membuka aplikasi, bukan halaman manual.
    e.respondWith(fetch(e.request).then((r) => { if (url.pathname === '/') caches.open(CACHE).then((c) => c.put('/', r.clone())); return r; }).catch(() => caches.match('/')));
  } else if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })));
  }
});
