import { watch } from 'vue'
import { useQuizStore } from '@/stores/quiz'
import { loadQuizAccuracy, saveQuizAccuracy } from '@/core/storage/userData'
import { debouncedSave } from '@/core/storage/pendingSaves'

/**
 * Binds the quiz-accuracy store to IndexedDB (Phase 6.2). `hydrate()` loads the
 * per-page windows; a debounced watch persists each answered question. Shares the
 * app DB — no separate quiz database. Best-effort; storage errors never surface.
 *
 * Today loads this too (not just the quiz view), so weakness scoring reflects quiz
 * history even when you open straight to the practice screen. `dispose()` flushes a
 * still-debounced write, so the last answer before leaving the quiz is kept.
 * Saves wait for a successful load, so a failed read can't wipe the stored history.
 */
export function useQuizPersistence(store = useQuizStore()) {
  /** Resolves whether the stored state was loaded (and saving is on). */
  async function hydrate(): Promise<boolean> {
    try {
      const map = await loadQuizAccuracy({ strict: true })
      if (map.size) store.setAll(map)
      saver.open()
      return true
    } catch (err) {
      console.error('Quiz accuracy could not be loaded; saving is paused', err)
      return false
    }
  }

  const saver = debouncedSave(saveQuizAccuracy, { open: false })
  const stop = watch(
    () => store.snapshot(),
    (snap) => saver.schedule(snap),
  )

  function dispose(): void {
    saver.dispose()
    stop()
  }

  return { hydrate, dispose }
}
