import { describe, it, expect, beforeEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { setActivePinia, createPinia } from 'pinia'
import { windowPages } from '@/core/reader/pageWindow'
import { useReaderStore } from '@/stores/reader'
import { useReaderPages } from '@/composables/useReaderPages'
import type { DataClient } from '@/core/data'
import type { FontLoader } from '@/core/fonts'

describe('windowPages', () => {
  it('returns current ±1 clamped and de-duplicated', () => {
    expect(windowPages(50, 604)).toEqual([49, 50, 51])
    expect(windowPages(1, 604)).toEqual([1, 2]) // no page 0
    expect(windowPages(604, 604)).toEqual([603, 604]) // no page 605
    expect(windowPages(1, 1)).toEqual([1]) // single-page layout
  })
})

/** Minimal DataClient/FontLoader doubles that record calls. */
function makeDoubles() {
  const pageCalls: Array<[string, number]> = []
  const fontCalls: Array<{ layout: string; page: number; tajweed?: boolean }> = []
  const prefetched: number[] = []
  const trCalls: string[] = []

  const data = {
    init: vi.fn(async () => ({})),
    pageCount: (layout: string) => (layout === 'qpc' ? 604 : 610),
    getPage: vi.fn(async (layout: string, page: number) => {
      pageCalls.push([layout, page])
      // Two words of surah 1 so translations have something to map.
      return {
        page,
        layout: [],
        words: [
          { id: 1, surah: '1', ayah: '1', word: '1', location: '1:1:1', text: 'a' },
          { id: 2, surah: '1', ayah: '1', word: '2', location: '1:1:2', text: 'b' },
        ],
      }
    }),
    getTranslations: vi.fn(async (lang: string, surah: number) => {
      trCalls.push(`${lang}:${surah}`)
      return { '1:1:1': `${lang}-the`, '1:1:2': `${lang}-praise` }
    }),
    prefetchPage: vi.fn((_layout: string, page: number) => prefetched.push(page)),
  } as unknown as DataClient

  const fonts = {
    init: vi.fn(async () => ({})),
    ensure: vi.fn(async (req: { layout: string; page: number; tajweed?: boolean }) => {
      fontCalls.push(req)
      return req.layout === 'indopak' ? 'indopak' : req.tajweed ? `tj-p${req.page}` : `qpc-p${req.page}`
    }),
    prefetch: vi.fn(),
  } as unknown as FontLoader

  return { data, fonts, pageCalls, fontCalls, prefetched, trCalls }
}

// A macrotask drains every pending microtask, however many hops the loader's
// promise chain takes (chunk and font now load in parallel via Promise.all).
const flush = async () => {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('useReaderPages', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('loads the window (current ±1) and configures store page counts', async () => {
    const { data, fonts, pageCalls } = makeDoubles()
    const reader = useReaderStore()
    reader.goToPage(50)
    const pages = useReaderPages(reader, { data, fonts })
    await flush()

    expect(reader.pageCount).toBe(604) // configured from manifest
    expect(new Set(pageCalls.map(([, p]) => p))).toEqual(new Set([49, 50, 51]))
    expect(pages.entry(50)?.status).toBe('ready')
    expect(pages.entry(50)?.family).toBe('tj-p50') // tajweed default on
    pages.dispose()
  })

  it('evicts pages outside the keep radius when paging', async () => {
    const { data, fonts } = makeDoubles()
    const reader = useReaderStore()
    reader.goToPage(50)
    const pages = useReaderPages(reader, { data, fonts, keepRadius: 1 })
    await flush()
    expect(pages.entry(49)).toBeTruthy()

    reader.goToPage(52)
    await flush()
    // 49 is now 3 away from 52 → evicted; 51/52/53 present.
    expect(pages.entry(49)).toBeUndefined()
    expect(pages.entry(52)?.status).toBe('ready')
    pages.dispose()
  })

  it('re-resolves the font family on tajweed toggle without refetching the chunk', async () => {
    const { data, fonts, pageCalls, fontCalls } = makeDoubles()
    const reader = useReaderStore()
    const pages = useReaderPages(reader, { data, fonts })
    await flush()
    const pageFetchesBefore = pageCalls.length
    expect(pages.entry(1)?.family).toBe('tj-p1')

    reader.toggleTajweed()
    await flush()
    expect(pages.entry(1)?.family).toBe('qpc-p1') // swapped to uthmani
    expect(pageCalls.length).toBe(pageFetchesBefore) // no new chunk fetches
    expect(fontCalls.some((r) => r.tajweed === false)).toBe(true)
    pages.dispose()
  })

  it('loads per-surah translations only when WBW is on, and swaps language', async () => {
    const { data, fonts, trCalls } = makeDoubles()
    const reader = useReaderStore()
    const pages = useReaderPages(reader, { data, fonts })
    await flush()
    // WBW off by default → no translations fetched or attached.
    expect(trCalls).toEqual([])
    expect(pages.entry(1)?.translations).toBeUndefined()

    reader.toggleWbw()
    await flush()
    expect(pages.entry(1)?.translations).toEqual({ '1:1:1': 'en-the', '1:1:2': 'en-praise' })
    expect(trCalls).toContain('en:1')

    reader.setWbwLang('bn')
    await flush()
    expect(pages.entry(1)?.translations?.['1:1:1']).toBe('bn-the')
    expect(trCalls).toContain('bn:1')

    reader.toggleWbw()
    await flush()
    expect(pages.entry(1)?.translations).toBeUndefined() // cleared when off
    pages.dispose()
  })

  it('requests the font without waiting for the page chunk (no extra round trip)', async () => {
    const { data, fonts, fontCalls } = makeDoubles()
    // The chunk never arrives: the font must already have been requested.
    ;(data.getPage as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}))
    const reader = useReaderStore()
    const pages = useReaderPages(reader, { data, fonts })
    await flush()
    expect(fontCalls.some((r) => r.page === 1)).toBe(true)
    expect(pages.entry(1)?.status).toBe('loading')
    pages.dispose()
  })

  it('neighbours wait for the page on screen (no bandwidth split), but not behind a prefetched one', async () => {
    const { data, fonts, pageCalls } = makeDoubles()
    const original = (data.getPage as ReturnType<typeof vi.fn>).getMockImplementation()!
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    ;(data.getPage as ReturnType<typeof vi.fn>).mockImplementation(async (layout: string, page: number) => {
      if (page === 1) await gate
      return original(layout, page)
    })
    const reader = useReaderStore()
    const pages = useReaderPages(reader, { data, fonts })
    await flush()
    expect(pageCalls).toEqual([]) // page 1 still pending, page 2 not requested
    expect(data.prefetchPage).not.toHaveBeenCalled()
    release()
    await flush()
    expect(pageCalls.map(([, p]) => p).sort()).toEqual([1, 2])
    expect(pages.entry(2)?.status).toBe('ready')

    // Turning to the prefetched page 2 starts its neighbour (3) at once.
    ;(data.getPage as ReturnType<typeof vi.fn>).mockImplementation(async (layout: string, page: number) => {
      if (page === 3) return new Promise(() => {}) // page 3 never arrives
      return original(layout, page)
    })
    reader.goToPage(2)
    await flush()
    expect(data.prefetchPage).toHaveBeenCalledWith('qpc', 3)

    // Turning to page 3, still loading, holds its neighbour (4) back.
    reader.goToPage(3)
    await flush()
    expect(data.prefetchPage).not.toHaveBeenCalledWith('qpc', 4)
    expect(pageCalls.some(([, p]) => p === 4)).toBe(false)
    pages.dispose()
  })

  it('a slow font from before a tajweed toggle does not replace the one the toggle loaded', async () => {
    const { data, fonts } = makeDoubles()
    let releaseTajweed: () => void = () => {}
    const slowTajweed = {
      ...fonts,
      ensure: vi.fn(async (req: { layout: string; page: number; tajweed?: boolean }) => {
        if (req.tajweed) await new Promise<void>((resolve) => (releaseTajweed = resolve))
        return req.tajweed ? `tj-p${req.page}` : `qpc-p${req.page}`
      }),
    } as unknown as FontLoader
    const reader = useReaderStore()
    const pages = useReaderPages(reader, { data, fonts: slowTajweed })
    await flush() // page 1's tajweed font is still downloading
    reader.toggleTajweed()
    await flush()
    expect(pages.entry(1)?.family).toBe('qpc-p1')

    releaseTajweed()
    await flush()
    expect(pages.entry(1)?.family).toBe('qpc-p1')
    expect(pages.entry(1)?.status).toBe('ready')
    pages.dispose()
  })

  it('retry() forces a fresh attempt at a page that failed to load', async () => {
    const { data, fonts, pageCalls } = makeDoubles()
    let failNext = true
    const fontsThatFailOnce = {
      ...fonts,
      ensure: vi.fn(async (req: { layout: string; page: number; tajweed?: boolean }) => {
        if (failNext) {
          failNext = false
          throw new Error('offline — font not cached')
        }
        return req.tajweed ? `tj-p${req.page}` : `qpc-p${req.page}`
      }),
    } as unknown as FontLoader
    const reader = useReaderStore()
    reader.goToPage(1)
    const pages = useReaderPages(reader, { data, fonts: fontsThatFailOnce })
    await flush()
    expect(pages.entry(1)?.status).toBe('error')
    const fetchesBeforeRetry = pageCalls.length

    pages.retry(1)
    await flush()

    expect(pages.entry(1)?.status).toBe('ready')
    expect(pageCalls.length).toBeGreaterThan(fetchesBeforeRetry) // re-fetched, not reused
    pages.dispose()
  })

  it('clears the cache and reloads on layout switch', async () => {
    const { data, fonts } = makeDoubles()
    const reader = useReaderStore()
    reader.goToPage(3)
    const pages = useReaderPages(reader, { data, fonts })
    await flush()
    expect(pages.entry(3)?.family).toBe('tj-p3')

    reader.setLayout('indopak')
    await flush()
    expect(pages.entry(3)?.family).toBe('indopak') // reloaded under new layout
    pages.dispose()
  })
})
