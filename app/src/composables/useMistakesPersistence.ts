import { watch } from 'vue'
import { useMistakesStore } from '@/stores/mistakes'
import { loadMistakes, saveMistakes } from '@/core/storage/userData'
import { debouncedSave } from '@/core/storage/pendingSaves'

/**
 * Binds the mistakes store to IndexedDB independently of the reader — so surfaces
 * that read mistakes without mounting the reader (e.g. the Progress view) still
 * see persisted marks. `hydrate()` loads them; a debounced watch persists changes.
 * The reader keeps its own binding via `useMistakes`; the two never mount at once
 * (separate routes). Best-effort — storage errors never surface.
 *
 * `dispose()` flushes a still-debounced write instead of dropping it. Leaving a
 * view within the debounce window would otherwise lose the change on disk, and
 * the next view's `hydrate()` would then read the stale copy back over memory.
 * Saves also wait for a successful load, so a failed read can't be followed by
 * a save that replaces every stored mark with the one just made.
 */
export function useMistakesPersistence(store = useMistakesStore()) {
  /** Resolves whether the stored state was loaded (and saving is on). */
  async function hydrate(): Promise<boolean> {
    try {
      const map = await loadMistakes({ strict: true })
      if (map.size) store.setAll(map)
      saver.open()
      return true
    } catch (err) {
      console.error('Mistakes could not be loaded; saving is paused', err)
      return false
    }
  }

  const saver = debouncedSave(saveMistakes, { open: false })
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
