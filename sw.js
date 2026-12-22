/* LifeGen Media: shows phone notifications (sent by the pushAlert function)
   and opens the right page when one is tapped. It doesn't cache anything. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// Always ask the server for the newest dashboard when it's opened (no stale copy after an update).
// Only the page itself; everything else loads as normal. Offline, it falls back to whatever the phone has.
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request, { cache: "no-cache" }).catch(() => fetch(e.request)).catch(() => offlinePage()));
});
// If the internet drops (or the laptop has just woken up), show a friendly page that retries by itself,
// instead of Safari's "FetchEvent.respondWith received an error".
function offlinePage() {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LifeGen Media</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#eee;font:16px/1.5 -apple-system,system-ui,sans-serif;text-align:center;padding:24px}
h1{font-size:1.3rem;margin:0 0 8px}p{margin:0 0 18px;color:#aaa}button{font:inherit;font-weight:700;padding:10px 22px;border-radius:999px;border:0;background:#fff;color:#111;cursor:pointer}</style></head>
<body><div><h1>Can't reach the dashboard right now</h1><p>Check your Wi-Fi or internet connection. This page will reload by itself once you're back online.</p>
<button onclick="location.reload()">Try again</button></div>
<script>addEventListener("online",()=>location.reload());let n=0;const t=setInterval(()=>{if(++n>40)return clearInterval(t);fetch(location.href,{cache:"no-store"}).then(r=>{if(r.ok)location.reload()}).catch(()=>{})},5000);</script></body></html>`;
  return new Response(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "LifeGen", {
    body: d.body || "", icon: "icon-192.png?v=2", badge: "badge-96.png", tag: d.tag || undefined, data: { url: d.url || "./" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./", self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) { await c.focus(); if ("navigate" in c) try { await c.navigate(url); } catch {} return; } }
    await self.clients.openWindow(url);
  })());
});
