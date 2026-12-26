// 電波の無い所でも、前に開いたときの時刻表で調べられるようにする。つながるときは必ず新しいものを取りに行く。
const NAME = "kaeri-v3b";
const FILES = ["./", "app.js", "engine.js", "style.css", "data/kochi.json", "vendor/leaflet.js", "vendor/leaflet.css", "icon.svg", "manifest.webmanifest"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(NAME).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith("kaeri-") && x !== NAME).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(NAME);
    try {
      const r = await fetch(e.request, { signal: AbortSignal.timeout(8000) });
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch (err) {
      const hit = await c.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
