import { watch } from 'vue'
import { useRecordingsStore } from '@/stores/recordings'
import { loadRecordings, saveRecordings, type StoredRecording } from '@/core/storage/userData'
import { debouncedSave, type DebouncedSave } from '@/core/storage/pendingSaves'

/**
 * Binds the recordings store to IndexedDB (7.6.2): a debounced watch persists
 * the list on change. Best-effort — storage errors never surface. Shares the
 * app DB (no separate database).
 *
 * `hydrate()` is idempotent **per app run** (Phase 12.4.1), matching
 * `useProgressPersistence`/`useDayLogPersistence` — recordings now have two
 * mount points (`RecordingPanel` and the Journal day-detail sheet), and a
 * naive second `hydrate()` calling `setAll()` from a fresh disk read could
 * overwrite a recording just added by the first view before its own debounced
 * save had flushed.
 *
 * Saves wait for a successful load, like `useProgressPersistence`: the list is
 * one value on disk, so saving it after a failed read would delete every
 * recording the user has.
 */
let hydrated: Promise<boolean> | null = null
let stopWatcher: (() => void) | null = null
let saver: DebouncedSave<readonly StoredRecording[]> | null = null

export function useRecordingsPersistence(store = useRecordingsStore()) {
  /** Resolves whether the stored state was loaded (and saving is on). */
  function hydrate(): Promise<boolean> {
    if (!stopWatcher) {
      const save = (saver = debouncedSave(saveRecordings, { open: false }))
      stopWatcher = watch(
        () => store.items,
        (items) => save.schedule(items),
        { deep: false },
      )
    }
    return (hydrated ??= loadRecordings({ strict: true }).then(
      (list) => {
        if (list.length) store.setAll(list)
        saver?.open()
        return true
      },
      () => {
        hydrated = null
        return false
      },
    ))
  }

  function dispose(): void {
    /* the watcher now lives for the app's lifetime — see module doc above */
  }

  return { hydrate, dispose }
}

/** Test-only: drop the singleton so a fresh Pinia/watcher can be bound. */
export function __resetRecordingsPersistence(): void {
  stopWatcher?.()
  stopWatcher = null
  hydrated = null
  saver?.cancel()
  saver = null
}
