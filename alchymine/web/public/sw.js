/**
 * A cookie-authenticated request does not need an Authorization header.
 * Only allow immutable framework assets in this shared browser cache.
 * A member's HTML, API responses and Next route data always use the network.
 */
const CACHE_NAME = "alchymine-static-v2";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith("alchymine-") && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    !url.pathname.startsWith("/_next/static/") ||
    url.search ||
    !["style", "script", "font", "image"].includes(request.destination) ||
    request.headers.has("Authorization")
  ) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    if (!cache) return fetch(request);
    const cached = await cache.match(request).catch(() => undefined);
    if (cached) return cached;

    const response = await fetch(request);
    const policy = response.headers.get("Cache-Control") || "";
    if (response.ok && !response.redirected && /\bimmutable\b/i.test(policy) &&
        !/\b(no-store|private|no-cache)\b/i.test(policy)) {
      await cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  })());
});
// Push notification handler
self.addEventListener("push", (event) => {
  const data = event.data?.json() ?? {};
  const title = data.title || "Alchymine";
  const options = {
    body: data.body || "Time for your daily practice",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data.tag || "alchymine-reminder",
    data: { url: data.url || "/" },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// Notification click handler
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url || "/";
  // Only allow same-origin URLs
  let targetUrl = self.location.origin + "/";
  try {
    const target = new URL(rawUrl, self.location.origin);
    if (target.origin === self.location.origin) targetUrl = target.href;
  } catch {
    // An invalid destination opens the home page.
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((clients) => {
      for (const client of clients) {
        if (client.url === targetUrl && "focus" in client) {
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
