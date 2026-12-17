/*
 * Transport service worker — hand-rolled, no dependency.
 *
 * Strategies:
 *  - Navigations: network-first (8s timeout). Public pages (/, /commuter,
 *    /login) fall back to their last cached copy, then to /offline.html.
 *    Authenticated dynamic pages (/driver, /operator) are NEVER cached as
 *    pages — offline /driver gets the static /offline-driver.html recorder,
 *    which reads only locally-stored config + queue (no other user's shell
 *    can ever be served). Other authenticated pages get /offline.html.
 *  - /api/*: network only, never cached. Live bus positions must not be
 *    served stale as if fresh, and POSTs (positions, shifts, auth) pass
 *    straight through.
 *  - /_next/static/*: cache-first (filenames are content-hashed, immutable).
 *  - Own icons: stale-while-revalidate.
 *  - Map data (OpenFreeMap vector tiles/fonts/sprites, OSM raster,
 *    MapLibre terrain DEMs): cache-first / stale-while-revalidate with an
 *    entry cap, so a panned-around city stays rendered offline without
 *    unbounded storage growth.
 *  - Everything else same-origin (incl. RSC payloads): network only.
 *
 * Push: "bus is N min away" alerts arrive via the push + notificationclick
 * handlers below (payloads built server-side in src/lib/push.ts).
 *
 * Updates: a new worker waits until the user taps "Refresh" in the update
 * banner (PwaManager posts SKIP_WAITING), then the page reloads itself.
 * Bump the cache version strings below when a strategy changes shape.
 */

const STATIC_CACHE = "transport-static-v2";
const PAGE_CACHE = "transport-pages-v1";
const MAP_CACHE = "transport-map-v1";
const CURRENT_CACHES = [STATIC_CACHE, PAGE_CACHE, MAP_CACHE];

const OFFLINE_URL = "/offline.html";
const OFFLINE_DRIVER_URL = "/offline-driver.html";
const PRECACHE = [
  OFFLINE_URL,
  OFFLINE_DRIVER_URL,
  "/offline-driver.js",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

// Public, session-free pages that may be cached for offline reloads.
const CACHEABLE_PAGES = new Set(["/", "/commuter", "/login"]);

const MAP_HOSTS = new Set([
  "tiles.openfreemap.org",
  "demotiles.maplibre.org",
  "tile.openstreetmap.org",
]);
const MAP_CACHE_MAX = 600;
const NAV_TIMEOUT_MS = 8000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => {})
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !CURRENT_CACHES.includes(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// --- Web Push: "BUS-01 is 4 min away" (payload built in src/lib/push.ts) ---
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Transport update" };
  }
  const title = data.title || "Transport update";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "",
      icon: data.icon || "/icons/icon-192.png",
      badge: data.badge || "/icons/icon-192.png",
      tag: data.tag,
      data: { url: data.url || "/commuter" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/commuter";
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (new URL(client.url).pathname === url && "focus" in client) {
            return client.focus();
          }
        }
        return self.clients.openWindow(url);
      })
  );
});

function fetchWithTimeout(request, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(request, { signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
}

async function trimCache(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  // Insertion order = oldest first; drop the excess from the front.
  await Promise.all(keys.slice(0, keys.length - max).map((k) => cache.delete(k)));
}

async function cacheFirst(request, cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && (response.status === 200 || response.type === "opaque")) {
    try {
      await cache.put(request, response.clone());
      if (maxEntries) void trimCache(cacheName, maxEntries);
    } catch {
      /* opaque cross-origin responses can refuse put() in some browsers */
    }
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then(async (response) => {
      if (response && (response.status === 200 || response.type === "opaque")) {
        try {
          await cache.put(request, response.clone());
          if (maxEntries) void trimCache(cacheName, maxEntries);
        } catch {
          /* ignore cache write failures */
        }
      }
      return response;
    })
    .catch(() => cached);
  return cached || network;
}

async function offlineDriverFallback() {
  const cache = await caches.open(STATIC_CACHE);
  return (
    (await cache.match(OFFLINE_DRIVER_URL)) ||
    (await cache.match(OFFLINE_URL)) ||
    new Response("You are offline.", {
      status: 503,
      headers: { "Content-Type": "text/plain" },
    })
  );
}

async function handleNavigation(request) {
  const url = new URL(request.url);
  const cacheable = CACHEABLE_PAGES.has(url.pathname);
  const driverPath =
    url.pathname === "/driver" ||
    url.pathname.startsWith("/driver/") ||
    url.pathname === OFFLINE_DRIVER_URL;
  // Cache.put() rejects navigate-mode Request objects in Chrome — key pages
  // by a plain Request for the same URL instead, and never let a cache
  // write failure break the navigation itself.
  const pageKey = new Request(url.href);
  try {
    const response = await fetchWithTimeout(request, NAV_TIMEOUT_MS);
    if (driverPath && (!response || response.status >= 500)) {
      return await offlineDriverFallback();
    }
    if (cacheable && response && response.ok) {
      try {
        const cache = await caches.open(PAGE_CACHE);
        await cache.put(pageKey, response.clone());
      } catch {
        /* cache write failed — the live response is what matters */
      }
    }
    return response;
  } catch {
    if (driverPath) return await offlineDriverFallback();
    if (cacheable) {
      const cache = await caches.open(PAGE_CACHE);
      const cached = await cache.match(pageKey);
      if (cached) return cached;
    }
    const cache = await caches.open(STATIC_CACHE);
    const offline = await cache.match(OFFLINE_URL);
    return (
      offline ||
      new Response("You are offline.", {
        status: 503,
        headers: { "Content-Type": "text/plain" },
      })
    );
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;

  // Non-GET (driver positions, shifts, auth, operator writes) — pass through.
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Cross-origin: only map data is cached; anything else goes to network.
  if (url.origin !== self.location.origin) {
    if (MAP_HOSTS.has(url.hostname)) {
      // Raster/DEM PNG tiles are immutable per coordinate; vector tiles,
      // TileJSON, glyphs and sprites can change shape upstream, so refresh.
      const immutable =
        url.hostname !== "tiles.openfreemap.org" || url.pathname.endsWith(".png");
      event.respondWith(
        immutable
          ? cacheFirst(request, MAP_CACHE, MAP_CACHE_MAX)
          : staleWhileRevalidate(request, MAP_CACHE, MAP_CACHE_MAX)
      );
    }
    return;
  }

  // APIs: live positions / auth'd data — never serve from cache.
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  // The offline recorder's static assets are precached and must render even
  // when /driver itself could not be fetched.
  if (url.pathname === "/offline-driver.js" || url.pathname === "/offline-driver.html") {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  // Hashed build assets: immutable.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  // Our own icons (also covers the shortcut/manifest icon fetches).
  if (url.pathname.startsWith("/icons/")) {
    event.respondWith(staleWhileRevalidate(request, STATIC_CACHE));
    return;
  }

  // Everything else same-origin (RSC payloads, dynamic pages' data, …):
  // network only. Deliberately not cached — see header comment.
});
