const cacheName = "deck-watashi-v1";
const shell = [
  "/styles.css?v=20260801",
  "/common.js?v=20260801",
  "/deck-form.js?v=20260801",
  "/deck-detail.js?v=20260801",
  "/deck-manage.js?v=20260801",
  "/shelf.js?v=20260801",
  "/favicon.svg",
];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(shell)));
  self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(names.filter((name) => name !== cacheName).map((name) => caches.delete(name))),
      ),
  );
  self.clients.claim();
});
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/decks")
  )
    return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});
