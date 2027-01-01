/**
 * Pure route-match predicates for `service-worker.ts`, split out so they're
 * unit-testable without pulling in Workbox's side-effecting top-level
 * registration calls (`clientsClaim()`, `precacheAndRoute`, ...).
 *
 * Both checks require same-origin: Workbox route-match callbacks see every
 * request the SW intercepts, cross-origin included — without the origin
 * check, a third-party URL whose path happens to start with `/data/` (e.g.
 * reciters.ts's `https://everyayah.com/data/...` verse-audio URLs) would get
 * swept into the app's own StaleWhileRevalidate cache buckets with no
 * expiration policy, growing unbounded.
 */
export function isAppDataRequest(url: URL): boolean {
  return url.origin === self.location.origin && url.pathname.startsWith('/data/')
}

export function isAppFontsRequest(url: URL): boolean {
  return url.origin === self.location.origin && url.pathname.startsWith('/fonts/')
}

/**
 * The two manifest files are the trust anchor for every hash-versioned `/data/*`
 * and `/fonts/*` URL — unlike those, they're NOT content-hashed (a hash can't
 * describe itself), so they can't be cache-first forever. Matched and routed
 * *before* the general data/fonts routes (Workbox is first-match-wins) so they
 * get stale-while-revalidate, with the cache emptied on every worker update,
 * instead of the generic cache-first (see service-worker.ts's header).
 */
export function isManifestRequest(url: URL): boolean {
  return (
    url.origin === self.location.origin &&
    (url.pathname === '/data/manifest.json' || url.pathname === '/fonts/manifest.json')
  )
}
