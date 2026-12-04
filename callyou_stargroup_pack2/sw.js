/* =========================================================
   call you — STAR GROUP | Service Worker (sw.js)
   Auto-Update Cache untuk index.html, style.css & Modul JS
   ========================================================= */

const CACHE_NAME = "callyou-stargroup-v3.5-20261203b";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=20261203",
  "./app.js?v=20261203",
  "./bpjs.js?v=20261203",
  "./scalping.js?v=20261203b",
  "./investment.js?v=20261203b",
  "./manifest.json",
  "./Gemini_Generated_Image_agras3agras3agra.jpg"
];

// 1. Install & langsung aktifkan versi baru tanpa menunggu tab ditutup
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        PRECACHE_ASSETS.map((assetUrl) =>
          cache.add(new Request(assetUrl, { cache: "no-cache" }))
        )
      );
    })
  );
});

// 2. Terima sinyal paksa aktif dari index.html jika worker sempat menunggu
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// 3. Activate & hapus seluruh cache versi lama
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

// 4. Fetch Strategy:
// - Lewati sw.js, origin eksternal (Firebase, Auth, CDN, API pasar live)
// - Network-First (no-cache) untuk file utama (.html, .css, .js, manifest.json)
// - Cache-First untuk aset statis lokal (logo, ikon, gambar)
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Jangan pernah intercept sw.js itu sendiri
  if (url.pathname.endsWith("/sw.js") || url.pathname === "/sw.js") {
    return;
  }

  // Jangan intercept request lintas-origin (Firebase, Google Auth/Fonts, CDN, API pasar live)
  if (url.origin !== self.location.origin) {
    return;
  }

  const isAppShell =
    req.mode === "navigate" ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith("manifest.json");

  if (isAppShell) {
    // Network-First: paksa cek versi terbaru dari server, fallback ke cache jika offline
    event.respondWith(
      fetch(req, { cache: "no-cache" })
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkRes;
        })
        .catch(() =>
          caches
            .match(req)
            .then((exactCached) => exactCached || caches.match(req, { ignoreSearch: true }))
            .then((cached) => cached || caches.match("./index.html"))
        )
    );
    return;
  }

  // Cache-First untuk logo & gambar statis lokal
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkRes;
        })
        .catch(() => new Response("", { status: 404, statusText: "Offline" }));
    })
  );
});
