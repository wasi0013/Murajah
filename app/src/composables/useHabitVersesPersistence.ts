import { watch } from 'vue'
import { useHabitVersesStore } from '@/stores/habitVerses'
import { loadHabitVerseCursor, saveHabitVerseCursor } from '@/core/storage/userData'
import { debouncedSave } from '@/core/storage/pendingSaves'

/**
 * Binds the habit-builder verse cursor to IndexedDB (the `habitVerses` key):
 * `hydrate()` loads it (call once at app start), and a debounced watch persists
 * changes off the render path. Best-effort — storage errors never surface.
 *
 * `dispose()` flushes a still-debounced write. Ticking the recite-ayahs habit and
 * leaving Today within the debounce window used to drop the advance on disk; the
 * next visit's `hydrate()` then rolled the cursor back, so the same ten verses
 * came round again the next day.
 *
 * Saves wait for a successful load. A failed read used to reset the cursor to
 * the first verse, and the next advance saved that over months of progress.
 */
export function useHabitVersesPersistence(store = useHabitVersesStore()) {
  /** Resolves whether the stored state was loaded (and saving is on). */
  async function hydrate(): Promise<boolean> {
    try {
      store.setAll(await loadHabitVerseCursor({ strict: true }))
      saver.open()
      return true
    } catch (err) {
      console.error('The verse cursor could not be loaded; saving is paused', err)
      return false
    }
  }

  const saver = debouncedSave(saveHabitVerseCursor, { open: false })
  const stop = watch(
    () => store.snapshot(),
    (snap) => saver.schedule(snap),
    { deep: true },
  )

  function dispose(): void {
    saver.dispose()
    stop()
  }

  return { hydrate, dispose }
}
