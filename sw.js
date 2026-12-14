/**
 * OweBook service worker — offline shell for the static app.
 * Caches static assets only. /api/* (Twilio voice webhook, call log)
 * is NEVER cached: voice activity must always be live.
 */
const CACHE = "owebook-shell-v2";
const SHELL = [
  ".",
  "index.html",
  "css/styles.css",
  "js/app.js",
  "js/ledger.js",
  "js/seed.js",
  "js/voice-ui.js",
  "js/receipt.js",
  "js/i18n.js",
  "js/tour.js",
  "js/nlp.js",
  "js/agent.js",
  "assets/logo.svg",
  "manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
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
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.pathname.startsWith("/api/")) return; // live data: network only
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return response;
      })
      .catch(() =>
        caches.match(event.request).then(
          (cached) => cached || caches.match("index.html")
        )
      )
  );
});
