import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './style.css'
import App from './App.vue'
import { router } from '@/router'
import { usePwaUpdate } from '@/composables/usePwaUpdate'
import { getDataClient } from '@/core/data'
import { getFontLoader } from '@/core/fonts'
import { afterFirstContent } from '@/core/perf/firstContent'

// Start the data worker and both manifests now, in parallel with the first
// route's chunk, rather than once that chunk has loaded and mounted: every
// view that shows Quran text awaits these before its first page request, and
// on a high-latency link each sequential hop costs a full round trip. Both
// calls are memoized, so a view's own later `init()` just joins this one. A
// failure is left for that view's call to retry and surface (caught here so
// it can't reach the boot fallback's unhandledrejection listener). Skipped on
// the static pages that never show Quran text (the download page is where
// Play Store links land, often on a slow connection).
if (!/^\/(download|tos|privacy)(\/|$)/.test(location.pathname)) {
  void getDataClient().init().catch(() => {})
  void getFontLoader().init().catch(() => {})
}

// The boot-fallback panel (index.html) is a dependency-free classic script so
// it still runs when this module never executes at all (old WebView, entry
// chunk 404, ...) — see the comment above its <style> block for the full
// rationale. These two hooks are how *this* module, once it does run, talks
// back to it: `__murajahBootReady` clears the spinner/timeout once there's
// something real on screen; `__murajahShowBootTrouble` surfaces the retry
// panel immediately on a known failure instead of waiting out the timeout.
// Both are optional — a plain `npm run dev`/test load that never touched
// index.html's fallback (e.g. Vitest's jsdom) simply has neither defined.
declare global {
  interface Window {
    __murajahBootReady?: () => void
    __murajahShowBootTrouble?: () => void
  }
}

const app = createApp(App)
app.use(createPinia()).use(router)

// `mount()` returns once the root component's own synchronous setup is done —
// well before the first route's lazy chunk has even been requested, let alone
// resolved. Clearing the boot fallback on `mount()` alone would hide the
// spinner while leaving an empty shell behind on a slow/failed first route:
// the original bug, minus the diagnosis. `router.isReady()` is the real
// signal — it resolves only once the initial navigation (including that lazy
// component) has completed, and rejects if it failed, which gets the retry
// panel up immediately instead of waiting out the full timeout.
let bootReady = false
void router.isReady().then(
  () => {
    bootReady = true
    window.__murajahBootReady?.()
  },
  (error: unknown) => {
    console.error('[router] initial navigation failed:', error)
    window.__murajahShowBootTrouble?.()
  },
)

// Vue swallows a setup/render error thrown during the initial mount by
// default (a console.error, no rethrow) — exactly the failure mode reported
// (dark screen, nothing loading, no visible error) if it happens to be what
// hangs boot. Logged either way; only escalates to the boot-trouble panel
// while the initial navigation hasn't resolved yet, so a later error deep in
// some already-running feature never re-hijacks the whole screen.
app.config.errorHandler = (error, _instance, info) => {
  console.error('[app] uncaught error:', error, info)
  if (!bootReady) window.__murajahShowBootTrouble?.()
}

app.mount('#app')

// Fire-and-forget: retires the legacy SW and registers the new one (see
// plans/archive/phase-10-pwa-migration.md §10.2) without blocking first paint.
// Deferred until first content: installing the new worker precaches the whole
// app shell (~100 files), which on a slow link would otherwise download
// alongside the first page's data and font.
// `.catch` guards against an unhandled rejection if `register()` itself
// throws (seen from some in-app browsers / locked-down environments) — a
// failure here must stay a non-fatal no-op for PWA/update-toast/pwa_boot
// (never an uncaught error), and it's already independent of page-view
// analytics (see router/index.ts), which is not gated on this succeeding.
// Logged, not swallowed silently — a real regression here should still be
// visible in the console/error monitoring, just never break the app.
void afterFirstContent().then(() =>
  usePwaUpdate()
    .init()
    .catch((error: unknown) => console.warn('[pwa] init failed (non-fatal):', error)),
)
