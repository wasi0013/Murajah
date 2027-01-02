import { computed, reactive, ref, watch, type ComputedRef } from 'vue'
import type { useReaderStore } from '@/stores/reader'
import type { DataClient } from '@/core/data'
import type { FontLoader, FontRequest } from '@/core/fonts'
import type { PageChunk } from '@/core/data/types'
import { getDataClient } from '@/core/data'
import { getFontLoader } from '@/core/fonts'
import { windowPages } from '@/core/reader/pageWindow'
import { markFirstContent } from '@/core/perf/firstContent'

export interface PageEntry {
  status: 'loading' | 'ready' | 'error'
  chunk?: PageChunk
  family?: string
  /** location → word-by-word gloss for the current WBW language (when WBW on). */
  translations?: Record<string, string>
}

export interface UseReaderPagesOptions {
  data?: DataClient
  fonts?: FontLoader
  /** Pages kept beyond the mounted window before eviction. Default 1. */
  keepRadius?: number
  /**
   * Resolves once the reader store's page/layout are finalized — i.e. once
   * the caller has restored persisted prefs (last-read page) and applied any
   * URL-driven location. Without this, the first `refresh()` below fires as
   * soon as `data.init()`/`fonts.init()` resolve, which races the (separate,
   * IndexedDB-backed) prefs restore: on a returning user deep in the Quran,
   * `reader.page` is still its store default (1) at that point, so this loads
   * page 1's chunk + font — wasted bandwidth — and only starts the *real*
   * page once prefs land and the page/layout watch below fires again, adding
   * a full extra round trip squarely on the path to first paint. Left unset
   * (every caller but ReaderView.vue), this is a no-op — `reader.page` is
   * already final at construction time for those.
   */
  readyGate?: Promise<void>
}

/**
 * Reactive loader behind the paged reader: keeps a small cache of loaded pages
 * (data chunk + resolved font family), (re)loads the current page and its ±1
 * neighbours whenever page/layout/tajweed change, prefetches those neighbours,
 * and evicts pages that fall outside the keep radius. Data + fonts are injected
 * so this is unit-testable without a browser. On init it also feeds the real
 * manifest page counts into the store (`configure`).
 */
export function useReaderPages(
  reader: ReturnType<typeof useReaderStore>,
  options: UseReaderPagesOptions = {},
) {
  const data = options.data ?? getDataClient()
  const fonts = options.fonts ?? getFontLoader()
  const keepRadius = options.keepRadius ?? 1

  const cache = reactive(new Map<number, PageEntry>())
  // Per-surah translation chunks, keyed `${lang}:${surah}` (layout-independent).
  const trCache = new Map<string, Record<string, string>>()
  const ready = ref(false)
  let cachedLayout = reader.layout

  const pages: ComputedRef<number[]> = computed(() => windowPages(reader.page, reader.pageCount))

  function fontRequest(page: number): FontRequest {
    return reader.layout === 'indopak'
      ? { layout: 'indopak', page }
      : { layout: 'qpc', page, tajweed: reader.tajweed }
  }

  async function load(page: number): Promise<void> {
    let entry = cache.get(page)
    if (!entry) {
      entry = reactive<PageEntry>({ status: 'loading' })
      cache.set(page, entry)
    }
    // Tajweed toggled while this loads: the load the toggle started owns the
    // entry's font and status, and this one finishing after it must not put the
    // other font back. (A layout switch replaces the entry outright.)
    const tajweed = reader.tajweed
    try {
      // Chunk and font in parallel: the font's URL doesn't depend on the chunk,
      // and fetching them one after the other cost a full extra round trip on
      // every page that wasn't already prefetched. Re-resolving the family is
      // cheap when already loaded (FontLoader caches), and swaps QPC↔tajweed on
      // toggle without refetching the chunk.
      const [chunk, family] = await Promise.all([
        entry.chunk ?? data.getPage(reader.layout, page),
        fonts.ensure(fontRequest(page)),
      ])
      entry.chunk = chunk
      if (reader.tajweed !== tajweed) return
      entry.family = family
      entry.status = 'ready'
    } catch {
      if (reader.tajweed === tajweed) entry.status = 'error'
      return
    } finally {
      if (page === reader.page) markFirstContent()
    }
    // Word-by-word glosses load after the surface is ready (non-blocking), so
    // the page renders immediately and translations fill into reserved space.
    if (reader.wbw) void loadTranslations(entry)
    else entry.translations = undefined
  }

  async function loadTranslations(entry: PageEntry): Promise<void> {
    const chunk = entry.chunk
    if (!chunk) return
    const lang = reader.wbwLang
    const surahs = [...new Set(chunk.words.map((w) => Number(w.surah)))]
    try {
      await Promise.all(
        surahs.map(async (surah) => {
          const key = `${lang}:${surah}`
          if (!trCache.has(key)) trCache.set(key, await data.getTranslations(lang, surah))
        }),
      )
    } catch {
      return // translations are enhancement-only; never break the reader
    }
    // Ignore if the user flipped WBW off or changed language while loading.
    if (!reader.wbw || reader.wbwLang !== lang) return
    const map: Record<string, string> = {}
    for (const w of chunk.words) {
      map[w.location] = trCache.get(`${lang}:${Number(w.surah)}`)?.[w.location] ?? ''
    }
    entry.translations = map
  }

  function refresh(): void {
    if (!ready.value) return
    // A layout switch changes what each page number contains — drop the cache.
    if (cachedLayout !== reader.layout) {
      cache.clear()
      cachedLayout = reader.layout
    }
    // Current page first; its neighbours (all within the mounted window) once
    // it's ready. A page's tajweed font is often 90-100KB, and started together
    // the next page's font split a slow link with the page on screen (1.9s
    // instead of 1.4s at 700kbps). A page that was already prefetched resolves
    // at once, so flipping through prefetched pages still prefetches ahead
    // without delay. Skipped if the reader has moved on meanwhile (the new
    // page's refresh loads its own neighbours).
    const current = reader.page
    const layout = reader.layout
    void load(current).then(() => {
      if (reader.page !== current || reader.layout !== layout) return
      for (const p of pages.value) if (p !== current) void load(p)
      // Warm the neighbours' data + font off the main thread (idempotent).
      data.prefetchPage(layout, current - 1)
      data.prefetchPage(layout, current + 1)
      fonts.prefetch(fontRequest(current - 1))
      fonts.prefetch(fontRequest(current + 1))
    })
    // Evict pages that fall outside the keep radius.
    for (const key of [...cache.keys()]) {
      if (Math.abs(key - reader.page) > keepRadius) cache.delete(key)
    }
  }

  const stop = watch(
    () => [reader.layout, reader.page, reader.tajweed, reader.wbw, reader.wbwLang],
    refresh,
  )

  void (async () => {
    await Promise.all([data.init(), fonts.init(), options.readyGate ?? Promise.resolve()])
    reader.configure({ qpc: data.pageCount('qpc'), indopak: data.pageCount('indopak') })
    ready.value = true
    refresh()
  })()

  return {
    ready,
    pages,
    entry: (page: number): PageEntry | undefined => cache.get(page),
    /** Force a fresh attempt at a page that failed to load (offline + not yet
     * downloaded, most commonly) — drops the errored entry so `load()` treats
     * it as new rather than reusing whatever partial state it left behind. */
    retry: (page: number): void => {
      cache.delete(page)
      void load(page)
    },
    dispose: () => stop(),
  }
}
