const SHELL = "ub-shell-v9";
const ASSETS = ["./", "index.html", "app.css", "app.js", "config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/badge-96.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("ub-shell") && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// network first for our own files, so updates land; cache as fallback offline
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.endsWith(".mp4")) return; // let the browser stream the movie itself (range requests)
  e.respondWith(
    fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(SHELL).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});

async function stash(dep) {
  const cache = await caches.open("ub-inbox");
  const res = await cache.match("inbox");
  const list = res ? await res.json() : [];
  if (!list.find((x) => x.id === dep.id)) list.push(dep);
  await cache.put("inbox", new Response(JSON.stringify(list.slice(-200)), { headers: { "Content-Type": "application/json" } }));
}

const fmt = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

self.addEventListener("push", (e) => {
  let dep = null;
  try { dep = e.data.json(); } catch {}
  if (dep && dep.type === "movie") {
    e.waitUntil(self.registration.showNotification(dep.title || "Your mind movie", {
      body: dep.body || "6 minutes. Breathe with the kaleidoscope. Feel it. Go.",
      icon: "icons/icon-192.png", badge: "icons/badge-96.png",
      tag: dep.id, data: { type: "movie", bedtime: !!dep.bedtime }, vibrate: [20, 80, 20],
    }));
    return;
  }
  if (!dep || !dep.id) {
    e.waitUntil(self.registration.showNotification("Universe Bank", { body: "A deposit just landed.", icon: "icons/icon-192.png" }));
    return;
  }
  const title = dep.title || `Deposit received: ${fmt(dep.amount)}`;
  const body = dep.body || `From: ${dep.from}\nMemo: ${dep.memo}`;
  e.waitUntil(Promise.all([
    stash(dep),
    self.registration.showNotification(title, {
      body,
      icon: "icons/icon-192.png",
      badge: "icons/badge-96.png",
      tag: dep.id,
      data: dep,
      vibrate: [30, 60, 30],
    }),
    self.clients.matchAll({ type: "window" }).then((cs) => cs.forEach((c) => c.postMessage({ type: "deposit", deposit: dep }))),
  ]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const dep = e.notification.data;
  const scope = self.registration.scope;
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (dep && dep.type === "movie") {
      if (cs.length) { await cs[0].focus(); cs[0].postMessage({ type: "movie", bedtime: !!dep.bedtime }); return; }
      await self.clients.openWindow(scope + "?movie=" + (dep.bedtime ? "night" : "1"));
      return;
    }
    if (cs.length && dep && dep.id) {
      const c = cs[0];
      await c.focus();
      c.postMessage({ type: "open", deposit: dep });
      return;
    }
    const url = dep && dep.id ? scope + "?d=" + encodeURIComponent(JSON.stringify({ id: dep.id, ts: dep.ts, amount: dep.amount, from: dep.from, memo: dep.memo, earn: !!dep.earn })) : scope;
    await self.clients.openWindow(url);
  })());
});
