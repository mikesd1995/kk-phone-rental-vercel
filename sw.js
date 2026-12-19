'use strict';

// KK Phone Rental — Security-Hardened Static-Asset-Only PWA Service Worker (AG-10)
// STRICT SECURITY CONTRACT (Governance V6.2 FINAL):
// - NEVER caches /api/*, /portal*, /admin*, authenticated responses, private files, or live availability/pricing.
// - ONLY caches allowlisted immutable public static shell assets (CSS, JS, icons, hero SVG, offline page).
// - Storefront HTML navigations ALWAYS go to network; /offline.html is served ONLY on network failure.

const CACHE_NAME = 'kk-static-shell-v20261219-w8-9a-w10b';
const OFFLINE_URL = '/offline.html';
const PRECACHE_URLS = [
  OFFLINE_URL,
  '/manifest.json',
  '/favicon.png',
  '/icon-192.png'
];

const FORBIDDEN_PREFIXES = ['/api/', '/portal', '/admin', '/__preview/'];
const STATIC_ASSET_ALLOWLIST_RE = /^\/(?:offline\.html|manifest\.json|favicon\.png|apple-touch-icon\.png|icon-192\.png|icon-512\.png|style\.css|config\.js|script\.js|assets\/[A-Za-z0-9._/-]+\.(?:css|svg|png|jpe?g|webp|woff2))$/;

function isForbiddenPath(pathname) {
  const p = String(pathname || '');
  return FORBIDDEN_PREFIXES.some(prefix => p === prefix || p.startsWith(prefix));
}

function isCacheableStaticRequest(request, origin) {
  if (!request || request.method !== 'GET') return false;
  let url;
  try { url = new URL(request.url); } catch (_) { return false; }
  if (url.origin !== origin) return false;
  if (isForbiddenPath(url.pathname)) return false;
  return STATIC_ASSET_ALLOWLIST_RE.test(url.pathname);
}

function isStorefrontNavigation(request, origin) {
  if (!request || request.method !== 'GET' || request.mode !== 'navigate') return false;
  let url;
  try { url = new URL(request.url); } catch (_) { return false; }
  if (url.origin !== origin) return false;
  if (isForbiddenPath(url.pathname)) return false;
  return true;
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('install', event => {
    event.waitUntil(
      caches.open(CACHE_NAME)
        .then(cache => cache.addAll(PRECACHE_URLS))
        .then(() => self.skipWaiting())
    );
  });

  self.addEventListener('activate', event => {
    event.waitUntil(
      caches.keys()
        .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
        .then(() => self.clients.claim())
    );
  });

  self.addEventListener('fetch', event => {
    const req = event.request;
    const origin = self.location.origin;

    // 1) Public storefront HTML navigation -> strictly network-only with offline fallback (never stale stock/price)
    if (isStorefrontNavigation(req, origin)) {
      event.respondWith(
        fetch(req).catch(() => caches.match(OFFLINE_URL).then((r) => r || new Response('Offline — please reconnect to check live availability.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })))
      );
      return;
    }

    // 2) Allowlisted static public assets -> stale-while-revalidate (skip opaque/error responses)
    if (!isCacheableStaticRequest(req, origin)) {
      return; // Pass straight through to network untouched (/api/*, /portal*, /admin*, POST, cross-origin)
    }

    event.respondWith(
      caches.open(CACHE_NAME).then(cache =>
        cache.match(req).then(cached => {
          const networkPromise = fetch(req).then(res => {
            if (res && res.ok && res.type === 'basic') {
              const cc = String(res.headers && res.headers.get('cache-control') || '').toLowerCase();
              if (!cc.includes('no-store') && !cc.includes('private')) {
                return cache.put(req, res.clone()).catch(() => {}).then(() => res);
              }
            }
            return res;
          });
          if (cached) {
            event.waitUntil(networkPromise.catch(() => {}));
            return cached;
          }
          return networkPromise;
        })
      )
    );
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CACHE_NAME,
    OFFLINE_URL,
    FORBIDDEN_PREFIXES,
    STATIC_ASSET_ALLOWLIST_RE,
    isForbiddenPath,
    isCacheableStaticRequest,
    isStorefrontNavigation
  };
}
