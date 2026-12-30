// 公開終了：端末に保存した古い時刻表を消し、この仕組みの登録を解除する。
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("kaeri-")) await caches.delete(k);
  await self.clients.claim();
  const cs = await self.clients.matchAll({ type: "window" });
  await self.registration.unregister();
  for (const c of cs) c.navigate(c.url).catch(() => {});
})()));
