// Scribiq offline helper. Notebooks themselves are stored in the browser
// (IndexedDB); this only keeps the app's own files so it opens without a
// connection:
//  - pages: network first (always fresh when online), cached copy offline
//    - one copy serves every notebook (the notebook id is in the ?query)
//  - Next.js build files (/_next/static, never change): cache first
//  - everything else from this site: cached copy, refreshed in background
const CACHE = "scribiq-v2";
const SHELL = [
  "/",
  "/notebook",
  "/pdf.worker.min.mjs",
  "/manifest.webmanifest",
  "/scribiq-icon-192.png",
  "/scribiq-mark.png",
  "/scribiq-mark-dark.png",
  "/scribiq-logo.png",
  "/scribiq-logo-dark.png",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    const key = url.pathname; // ignore ?id=... - same page for every notebook
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(CACHE).then((c) => c.put(key, res.clone()));
          return res;
        })
        .catch(() => caches.match(key).then((hit) => hit || caches.match("/")))
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
            return res;
          })
      )
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      const fresh = fetch(req)
        .then((res) => {
          if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => hit);
      return hit || fresh;
    })
  );
});
