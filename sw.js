// Lets the app open offline. Uses the newest files when online and the saved copies otherwise.
// Only the app's own code is kept here; vault data and Microsoft traffic never pass through.
const CACHE = "password-vault-app";
const FILES = ["./", "app.js", "config.js", "onedrive.js", "store.js", "vault.js", "style.css",
  "manifest.webmanifest", "vendor/argon2.umd.min.js", "vendor/msal-browser.min.js",
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const name = e.request.mode === "navigate" ? "./" : url.href.slice(self.registration.scope.length);
  if (e.request.method !== "GET" || !url.href.startsWith(self.registration.scope) || !FILES.includes(name)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const kept = await cache.match(name);
    try {
      const fresh = await fetch(e.request, { cache: "no-cache", ...(kept && { signal: AbortSignal.timeout(4000) }) });
      if (fresh.ok) await cache.put(name, fresh.clone());
      return fresh.ok || !kept ? fresh : kept;
    } catch (err) {
      if (kept) return kept;
      throw err;
    }
  })());
});
