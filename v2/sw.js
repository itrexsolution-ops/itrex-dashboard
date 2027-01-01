// Nur die App-Huelle wird gecacht, nie Daten (Supabase-Aufrufe gehen direkt ans Netz).
// v2: Selbstheilung - nach Uebernahme durch eine neue Version werden offene Seiten einmal neu geladen,
// damit auch alt gespeicherte Verknuepfungen automatisch auf die neue Version kommen.
const C = "rex-shell-v40";
const SHELL = ["./", "index.html", "manifest.webmanifest", "vendor/supabase-2.120.0.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    try {
      const ks = await caches.keys();
      await Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)));
      await self.clients.claim();
      const cs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of cs) { try { await c.navigate(c.url); } catch (x) { try { c.postMessage({ t: "reload" }); } catch (y) {} } }
    } catch (x) {}
  })());
});
self.addEventListener("message", e => { if (e.data === "SKIP_WAITING") self.skipWaiting(); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== "GET") return;
  if (u.pathname.endsWith("/clip-test.html")) return;  // Clip-Test nie cachen (temporaer)
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});

// ---- Benachrichtigungen (Web Push) ----
self.addEventListener("push", e => {
  let d = { title: "REX TRADING", body: "Neues Signal", url: "./" };
  try { if (e.data) d = Object.assign(d, e.data.json()); } catch (x) { try { d.body = e.data.text(); } catch (y) {} }
  e.waitUntil(self.registration.showNotification(d.title || "REX TRADING", {
    body: d.body || "", icon: "icon-192.png", badge: "icon-192.png",
    data: { url: d.url || "./" }, tag: d.tag || "itrex"
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(cs => {
    for (const c of cs) { if (c.url.indexOf(location.origin) === 0) { try { c.focus(); c.navigate(url); return; } catch (x) {} } }
    return clients.openWindow(url);
  }));
});
