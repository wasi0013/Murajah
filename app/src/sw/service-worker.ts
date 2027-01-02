/// <reference lib="webworker" />
/**
 * Murajah service worker (redesigned app) — see plans/archive/phase-10-pwa-migration.md.
 *
 * - Navigation (documents): Workbox NetworkFirst on Android/desktop, with a
 *   `networkTimeoutSeconds` — a NetworkFirst
 *   with no timeout waits on the network indefinitely before ever trying the
 *   cache, so a returning user on a degraded-but-not-fully-offline connection
 *   (reported: a themed-but-empty screen, nothing rendering, no error — CSS
 *   painted the body but the shell never arrived) would hang rather than
 *   falling back to a perfectly good cached app shell. iOS/iPadOS instead gets
 *   `networkOnlyNavigation` — a plain fetch with zero Cache Storage
 *   involvement — because iOS WebKit has repeatedly broken on synthesized/cached
 *   Responses used to fulfil a navigation (three distinct incidents in the legacy
 *   `source/sw.js`, most recently WebKitBlobResource error 1 on Home Screen PWA
 *   relaunch; see plan §0.1). The `IS_IOS` gate mirrors that file's hotfix
 *   byte-for-byte in intent so both codebases reason about iOS the same way.
 * - `data/manifest.json` and `fonts/manifest.json`: stale-while-revalidate,
 *   on every platform. These two files are the trust anchor every other
 *   `/data/*`/`/fonts/*` URL's content hash is checked against. They used to
 *   be network-first, which made every launch wait on a round trip (up to the
 *   4s timeout) before the first page could even be requested, however much
 *   was cached: seconds per launch on the slow links most users are on. Now
 *   the cached copy answers at once and the network refreshes it for the next
 *   launch. A new worker fetches both afresh while it installs (online by
 *   definition: it just downloaded itself), so new app code starts against a
 *   manifest from its own deploy; a data-only deploy shows up one launch later.
 *   The cached copy is never deleted: activation can happen on an offline
 *   relaunch, and it is the only copy. See routeMatchers.ts's `isManifestRequest`.
 * - Everything else under `/data/*`: cache-first on every platform, iOS
 *   included. Every dataset/index URL now carries a `?v=<hash>` of its own
 *   content (data-pipeline/src/lib/manifest.mjs), so a cache hit is never
 *   stale by construction — nothing left to revalidate, making cache-first a
 *   pure performance win over the previous stale-while-revalidate.
 * - Everything else under `/fonts/*`: cache-first too. Per-page font files
 *   aren't content-hashed (binary assets don't have JSON's silent-schema-drift
 *   failure mode, so the manifest-bloat cost of per-file hashing wasn't worth
 *   it — see the plan), but each URL is treated as immutable by convention
 *   (mirrors `_headers`), same as before.
 * - `clientsClaim()` on activate, matching legacy's aggressive-takeover
 *   precedent for *uncontrolled* clients (a fresh install, or the very first
 *   legacy→new handoff). `skipWaiting()` is deliberately NOT called
 *   automatically — a waiting worker instead sits until the app's update
 *   toast (`usePwaUpdate`) posts `SKIP_WAITING` on an explicit user tap (see
 *   plan decision 5: invite a refresh, never silently yank an open tab out
 *   from under a mid-recitation user).
 */
import { clientsClaim } from 'workbox-core'
import { precacheAndRoute } from 'workbox-precaching'
import { registerRoute } from 'workbox-routing'
import { CacheFirst, NetworkFirst, StaleWhileRevalidate } from 'workbox-strategies'
import { isAppDataRequest, isAppFontsRequest, isManifestRequest } from './routeMatchers'

declare let self: ServiceWorkerGlobalScope

const IS_IOS = new URL(self.location.href).searchParams.get('platform') === 'ios'

// The navigation route is NetworkFirst and needs the network given a fair
// chance before falling back, but should never hang past this on a degraded
// connection.
const NETWORK_TIMEOUT_SECONDS = 4

clientsClaim()

// Precaching the app shell is exactly the thing iOS's navigation bug family
// keeps finding new ways to break on — skip it there entirely. Android/desktop
// get the normal Workbox-injected manifest.
if (!IS_IOS) {
  precacheAndRoute(self.__WB_MANIFEST)
}

/**
 * Network-only navigation for iOS/iPadOS: no `cache.put`, no `cache.match`
 * fallback — nothing WebKit can later decide is stale or invalid. The
 * tradeoff (accepted, see plan decision 2): iOS loses "read fully offline
 * forever" for the app shell but keeps everything below (per-page data/fonts).
 */
async function networkOnlyNavigation(request: Request): Promise<Response> {
  try {
    return await fetch(request)
  } catch {
    return new Response('Offline — please reconnect and try again.', {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'Content-Type': 'text/plain' },
    })
  }
}

if (IS_IOS) {
  registerRoute(({ request }) => request.mode === 'navigate', ({ request }) => networkOnlyNavigation(request))
} else {
  registerRoute(
    ({ request }) => request.mode === 'navigate',
    new NetworkFirst({ cacheName: 'murajah-app-navigation', networkTimeoutSeconds: NETWORK_TIMEOUT_SECONDS }),
  )
}

/**
 * A missing `/data` or `/fonts` asset returns the SPA shell (index.html, 200
 * text/html) via Cloudflare's not-found fallback rather than a real 404. Both
 * transports already reject that HTML at parse time (see transport.ts), but
 * the SW's cache would otherwise *store* the shell under the asset's URL,
 * poisoning it so the parse error persists across reloads. Refuse to cache any
 * text/html response on these sub-resource routes — refusing the write means
 * the entry never gets created, so it's still a cache miss (retried against
 * the network) next time, and a poisoned URL self-heals the moment a real
 * JSON/woff2 response comes back. Never applied to the navigation route below
 * — that one must cache HTML.
 */
const isHtml = (response: Response) => (response.headers.get('content-type') ?? '').includes('text/html')
const rejectHtml = {
  cacheWillUpdate: async ({ response }: { response: Response }) => (isHtml(response) ? null : response),
}

// Registered BEFORE the general /data/ and /fonts/ routes below — Workbox
// routing is first-match-wins, so the two manifest files never fall through to
// the generic (cache-first) routes. Stale-while-revalidate: see the header.
// `rejectHtml` here too: a manifest URL that falls through to the SPA shell
// would otherwise cache that HTML and serve it as the manifest.
const MANIFEST_CACHE = 'murajah-app-manifest'
const MANIFEST_PATHS = ['/data/manifest.json', '/fonts/manifest.json']
registerRoute(
  ({ url }) => isManifestRequest(url),
  new StaleWhileRevalidate({ cacheName: MANIFEST_CACHE, plugins: [rejectHtml] }),
)

/**
 * Bring both manifests up to date for the code this worker serves. A failure
 * keeps the cached copy (the same one-launch staleness as any launch) rather
 * than failing the install: on iOS, with no precache, that would be a new way
 * for an update to stall.
 */
async function refreshManifests(): Promise<void> {
  const cache = await caches.open(MANIFEST_CACHE)
  await Promise.all(
    MANIFEST_PATHS.map(async (path) => {
      try {
        const response = await fetch(path, { cache: 'no-cache' })
        if (response.ok && !isHtml(response)) await cache.put(path, response)
      } catch (error) {
        console.warn(`[sw] could not refresh ${path}; keeping the cached copy`, error)
      }
    }),
  )
}

self.addEventListener('install', (event) => {
  event.waitUntil(refreshManifests())
})

// cacheName bumped to -v3 (was stale-while-revalidate -v2): abandons any
// entries a prior version cached under an unversioned URL, rather than a
// cache-first hit serving one of those forever. New URLs are all `?v=<hash>`
// (data) or treated as immutable by convention (fonts, see the docstring
// above), so cache-first has nothing to revalidate going forward.
registerRoute(
  ({ url }) => isAppDataRequest(url),
  new CacheFirst({ cacheName: 'murajah-app-data-v3', plugins: [rejectHtml] }),
)

registerRoute(
  ({ url }) => isAppFontsRequest(url),
  new CacheFirst({ cacheName: 'murajah-app-fonts-v3', plugins: [rejectHtml] }),
)

/**
 * Caches earlier versions of this worker wrote and nothing reads any more. Named
 * one by one rather than "everything not current": Workbox's precache bucket
 * has its own name and must survive.
 */
const RETIRED_CACHES = ['murajah-app-data', 'murajah-app-fonts', 'murajah-app-data-v2', 'murajah-app-fonts-v2']

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all(RETIRED_CACHES.map((name) => caches.delete(name))))
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})
