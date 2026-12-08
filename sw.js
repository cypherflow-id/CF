/* =========================================================
   call you — STAR GROUP | Service Worker (sw.js)
   Auto-Update Cache untuk index.html & Modul JS (v20)
   ========================================================= */

const CACHE_NAME = "callyou-stargroup-v2.0-20261208";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./app.js?v=20261208_v20",
  "./bpjs.js?v=20261208_v20",
  "./scalping.js?v=20261208_v20",
  "./investment.js?v=20261208_v20",
  "./manifest.json",
  "./icon.png"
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
// - Jangan pernah fallback file .js ke index.html (mencegah SyntaxError '<')
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  if (url.pathname.endsWith("/sw.js") || url.pathname === "/sw.js") {
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  const isNavigate = req.mode === "navigate" || url.pathname.endsWith(".html") || url.pathname === "/";
  const isAssetCode =
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith("manifest.json");

  if (isNavigate) {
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
            .then((exactCached) => exactCached || caches.match("./index.html"))
        )
    );
    return;
  }

  if (isAssetCode) {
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
            .then((cached) => cached || new Response("", { status: 404, statusText: "Script Unavailable" }))
        )
    );
    return;
  }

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
