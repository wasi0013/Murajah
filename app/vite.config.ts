import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin, type Rollup } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { READER_PATH_RE } from './src/router/readerPaths.ts'

/**
 * Start downloading the reader route's chunks and CSS from the HTML, in
 * parallel with the entry bundle, when the URL is a reader path. Without this
 * the reader's code is only requested once the entry has downloaded and the
 * router has run: a full extra round trip (0.5-1s on the slow, high-latency
 * links many users are on) before the first Quran page can even start
 * loading. The URL check runs inline, so other routes don't pay for it.
 */
function preloadReaderRoute(): Plugin {
  let base = '/'
  return {
    name: 'murajah:preload-reader-route',
    apply: 'build',
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const bundle = ctx.bundle
        if (!bundle || !ctx.chunk) return html
        const chunks = new Map<string, Rollup.OutputChunk>()
        for (const out of Object.values(bundle)) if (out.type === 'chunk') chunks.set(out.fileName, out)
        // Everything the entry already loads (and Vite already preloads).
        const loaded = new Set<string>()
        const walk = (file: string, into: Set<string>) => {
          if (into.has(file) || loaded.has(file)) return
          into.add(file)
          for (const dep of chunks.get(file)?.imports ?? []) walk(dep, into)
        }
        walk(ctx.chunk.fileName, loaded)
        const reader = [...chunks.values()].find((c) => c.facadeModuleId?.endsWith('/src/features/reader/ReaderView.vue'))
        if (!reader) throw new Error('preloadReaderRoute: ReaderView chunk not found')
        const js = new Set<string>()
        walk(reader.fileName, js)
        const css = new Set<string>()
        for (const file of js) for (const c of chunks.get(file)?.viteMetadata?.importedCss ?? []) css.add(c)
        // crossOrigin='' matches the links Vite's own runtime preloader adds
        // later; a different credentials mode would miss the preload and fetch
        // everything twice.
        // The preloads start once the app-shell stylesheet has loaded: issued
        // alongside it, ~20 requests split the bandwidth with the one file the
        // "Loading…" screen waits on, and on a slow link users stared at a
        // blank page for longer. The stylesheet is small, so they still start
        // well before the entry bundle has finished downloading.
        const script =
          `(function(){if(!${READER_PATH_RE.toString()}.test(location.pathname))return;` +
          `function a(r,h,s){var l=document.createElement('link');l.rel=r;l.crossOrigin='';l.href=${JSON.stringify(base)}+h;if(s)l.as=s;document.head.appendChild(l)}` +
          `var done=false;function go(){if(done)return;done=true;` +
          `${JSON.stringify([...js])}.forEach(function(h){a('modulepreload',h)});` +
          `${JSON.stringify([...css])}.forEach(function(h){a('preload',h,'style')})}` +
          `var s=document.querySelector('link[rel="stylesheet"]');` +
          `if(!s||s.sheet)go();else{s.addEventListener('load',go);s.addEventListener('error',go)}})()`
        // Vite emits the app-shell stylesheet after the entry script and its
        // module preloads. Over HTTP/1.1 (6 connections per host) that queued
        // the one file first paint waits on behind seven scripts; put it first.
        const sheet = html.match(/<link rel="stylesheet"[^>]*>\n?/)?.[0]
        const entry = html.match(/<script type="module" crossorigin src="[^"]*"><\/script>/)?.[0]
        if (sheet && entry && html.indexOf(sheet) > html.indexOf(entry)) {
          html = html.replace(sheet, '').replace(entry, `${sheet.trim()}\n    ${entry}`)
        }
        return {
          html,
          tags: [{ tag: 'script', children: script, injectTo: 'head' }],
        }
      },
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    vue(),
    tailwindcss(),
    preloadReaderRoute(),
    VitePWA({
      // Hand-written SW (not auto-generated) — required so it can branch once
      // at top level on `?platform=ios` (see src/sw/service-worker.ts and
      // plans/archive/phase-10-pwa-migration.md decision 1). `injectRegister: false`:
      // registration is hand-rolled in main.ts, both because the device-gated
      // URL needs a query string the virtual-module registrar can't express,
      // and because it must run *after* legacy-SW teardown (10.2), not before.
      strategies: 'injectManifest',
      injectRegister: false,
      srcDir: 'src/sw',
      filename: 'service-worker.ts',
      injectManifest: {
        // Mushaf page images are cached via the app's own IndexedDB blob cache
        // (MushafClient), not Cache Storage — excluded from the precache manifest.
        // The logo (3KB + 10KB): the tab bar, the download page and the audio
        // lock-screen artwork use it, so it still shows offline.
        globPatterns: ['**/*.{js,css,html}', 'logo-96.png', 'logo-256.webp'],
      },
      // Don't precache the manifest's install icons. They carry a revision, so
      // Workbox fetched them cache-busted on every first visit: ~450KB of PNG,
      // again, right after the browser had downloaded them for the manifest.
      // The browser keeps its own copy of the icon for an installed app.
      includeManifestIcons: false,
      manifest: {
        name: 'Murajah - Quran Memorization',
        short_name: 'Murajah',
        description: 'A beautiful Quran memorization and revision tracking app that works offline',
        // Matches legacy's effective scope/start_url so existing Home Screen
        // installs don't orphan when this SW takes over (plan §0, task 10.6.1).
        scope: '/',
        start_url: '/index.html',
        display: 'standalone',
        orientation: 'portrait-primary',
        background_color: '#ffffff',
        theme_color: '#3b82f6',
        lang: 'en',
        dir: 'ltr',
        categories: ['education', 'lifestyle', 'books'],
        icons: [
          { src: '/pwa-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/pwa-icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // Module preloading stays on (Vite's default), in the HTML and for lazy
  // routes. It was turned off once to shave ~75ms off Lighthouse's simulated
  // FCP (150ms RTT), but that made every level of the import graph its own
  // round trip: the reader route's chunks arrived in four serial waves after
  // the entry. On the high-latency links most of our users are on (300-800ms
  // RTT), that cost seconds before the first page. Preloading fetches a
  // route's whole graph in one wave.
})
