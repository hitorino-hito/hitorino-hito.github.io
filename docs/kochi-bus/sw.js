// 前の版（kaeri-v4 より前）の保存が残っていた端末では、保存を消したあと、開いている前の版の画面を新しい画面に切り替える（ブラウザーが 10 分間持つ古い画面を避けるため、アドレスに ?v= を付ける）。
// 電波の無い所でも、前に開いたときの時刻表で調べられるようにする。つながるときは、ブラウザーの保存を使わず、必ず新しいものかを公開元に確かめる。
const NAME = "kaeri-v4";
const FILES = ["./", "app.js?v=4", "engine.js", "style.css?v=4", "data/kochi.json?v=4", "vendor/leaflet.js", "vendor/leaflet.css", "icon.svg", "manifest.webmanifest"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(NAME).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  const old = (await caches.keys()).filter((x) => x.startsWith("kaeri-") && x !== NAME);
  await Promise.all(old.map((x) => caches.delete(x)));
  await self.clients.claim();
  if (old.length) for (const c of await self.clients.matchAll({ type: "window" })) { const u = new URL(c.url); u.searchParams.set("v", NAME.slice(-1)); c.navigate(u.href).catch(() => {}); }
})()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(NAME);
    try {
      const r = await fetch(e.request, { cache: "no-cache", signal: AbortSignal.timeout(8000) });
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch (err) {
      const hit = await c.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
