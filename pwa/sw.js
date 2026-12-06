/* SpritAlarm service worker: the app opens offline with the last loaded prices. */
const VERSION = "spritalarm-__VERSION__";  // set by the Pages workflow
const SHELL = [
  "./", "index.html", "ha-stubs.js", "app.js", "spritalarm-card.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// App files and the icon font: cache first, refreshed in the background. Prices and stations
// (E-Control, OpenStreetMap) always go to the network; the app keeps the last ones itself.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.origin !== self.location.origin && url.hostname !== "cdn.jsdelivr.net") return;
  if (url.origin === self.location.origin && url.pathname.includes("/data/")) {
    // charging stations (rebuilt every night): network first, the cached copy only offline
    event.respondWith(
      fetch(event.request).then((resp) => {
        if (resp.ok) { const copy = resp.clone(); caches.open(VERSION).then((c) => c.put(event.request, copy)); }
        return resp;
      }).catch(() => caches.match(event.request)),
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then((hit) => {
      const net = fetch(event.request).then((resp) => {
        if (resp.ok) { const copy = resp.clone(); caches.open(VERSION).then((c) => c.put(event.request, copy)); }
        return resp;
      }).catch(() => hit);
      return hit || net;
    }),
  );
});

// tapping a price alarm opens the app
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((list) => (list[0] ? list[0].focus() : self.clients.openWindow("./"))),
  );
});
