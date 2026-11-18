import { watch } from 'vue'
import type { useReaderStore } from '@/stores/reader'
import { useMistakesStore } from '@/stores/mistakes'
import { useProgressStore } from '@/stores/progress'
import type { DataClient } from '@/core/data'
import type { NavIndex } from '@/core/data/types'
import { getDataClient } from '@/core/data'
import { loadMistakes, saveMistakes } from '@/core/storage/userData'
import { debouncedSave } from '@/core/storage/pendingSaves'

/**
 * Binds the mistakes store to the reader and to persistence. Marking always
 * keys by the word's **QPC page** (the legacy canonical space): in QPC layout
 * that's the current page; in Indopak it's resolved from the QPC nav index
 * (the ayah's page), so Indopak marks land in the same keyspace as legacy/QPC
 * data. Display is page-agnostic (global id membership), so it just works.
 * When the QPC index can't be loaded, a tap in Indopak marks nothing: the
 * Indopak page number names different verses, so the mark and its strength
 * penalty would land on the wrong page.
 */
export function useMistakes(
  reader: ReturnType<typeof useReaderStore>,
  data: DataClient = getDataClient(),
) {
  const store = useMistakesStore()
  const progress = useProgressStore()
  let qpcNav: NavIndex | undefined

  async function qpcPageFor(location: string): Promise<number | undefined> {
    if (!qpcNav) {
      try {
        await data.init()
        qpcNav = await data.getNavIndex('qpc')
      } catch {
        return undefined
      }
    }
    const ayah = location.split(':').slice(0, 2).join(':')
    return qpcNav.ayahToPage[ayah]
  }

  /**
   * Toggle the tapped word's mistake mark (resolving its QPC page). Marking a new
   * mistake also drops that page's memorization strength by 1 (Phase 4.1.4);
   * un-marking never restores it (strength only rises via a clean recitation).
   */
  async function markWord(location: string, wordId: number): Promise<void> {
    const qpcPage = reader.layout === 'qpc' ? reader.page : await qpcPageFor(location)
    if (qpcPage === undefined) return
    const marked = store.toggle(qpcPage, wordId)
    if (marked) progress.penalizeMistake(qpcPage)
  }

  /** Saves wait for this to succeed, so a failed read is never followed by a wiping save. */
  async function hydrate(): Promise<void> {
    try {
      const map = await loadMistakes({ strict: true })
      if (map.size) store.setAll(map)
      saver.open()
    } catch (err) {
      console.error('Mistakes could not be loaded; saving is paused', err)
    }
  }

  const saver = debouncedSave(saveMistakes, { open: false })
  const stop = watch(
    () => store.snapshot(),
    (snap) => saver.schedule(snap),
  )

  /** Flushes a still-debounced write: a mark made just before leaving the reader is kept. */
  function dispose(): void {
    saver.dispose()
    stop()
  }

  return { store, markWord, hydrate, dispose }
}
