// Bump CACHE when app shell files change.
const CACHE = "evp-v1";
const SHELL = ["./", "index.html", "app.js", "pricing.js", "styles.css", "manifest.webmanifest", "icons/icon.svg",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css", "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Charger data: network first (prices change daily), fall back to cache offline
  if (url.origin === location.origin && url.pathname.includes("/data/build/")) {
    e.respondWith(fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request)));
    return;
  }
  // App shell and Leaflet: cache first
  if (url.origin === location.origin || url.host === "unpkg.com") {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
  // Everything else (map tiles, postcodes.io) goes straight to the network
});
