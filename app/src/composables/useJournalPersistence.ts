import { useJournalStore } from '@/stores/journal'
import { saveJournalNote } from '@/core/storage/journalStorage'
import { onPageHide } from '@/core/storage/pendingSaves'

const DEBOUNCE_MS = 300

/**
 * Debounced disk persistence for reflection notes only (Phase 12.1.3) — a
 * companion to `stores/journal.ts`, not a replacement for it. `addEvent`
 * already writes straight through to `appendJournalEvent` from inside the
 * store itself (events are infrequent; no debounce needed), so this
 * composable's only job is the note's keystroke-rate save.
 *
 * One `setTimeout` per **date** being actively edited — editing two different
 * days' notes debounces each independently, and re-editing the same day within
 * the window resets that day's timer rather than queuing a second write.
 * Reads the note to save from the store at fire time (not a captured closure
 * value), so the very last edit wins regardless of how many times
 * `scheduleNoteSave` fired in between.
 */
export function useJournalPersistence(journal = useJournalStore()) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function save(date: string): void {
    timers.delete(date)
    const entry = journal.get(date)
    if (!entry) return
    void saveJournalNote(date, entry.note, entry.noteUpdatedAt ?? new Date().toISOString())
  }

  function scheduleNoteSave(date: string): void {
    const existing = timers.get(date)
    if (existing) clearTimeout(existing)
    timers.set(date, setTimeout(() => save(date), DEBOUNCE_MS))
  }

  /** Write every pending note now. */
  function flush(): void {
    for (const [date, timer] of [...timers]) {
      clearTimeout(timer)
      save(date)
    }
  }

  // Backgrounding the app freezes the timers, and the OS may kill it there.
  const stopFlushOnHide = onPageHide(flush)

  /**
   * Write every pending note now (component unmount). The day sheet unmounts the
   * moment it closes, so cancelling here instead dropped whatever was typed in the
   * last debounce window, and the next month load then read the older note back.
   */
  function dispose(): void {
    flush()
    stopFlushOnHide()
  }

  return { scheduleNoteSave, dispose }
}
