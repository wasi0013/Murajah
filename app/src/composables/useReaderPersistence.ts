import { watch } from 'vue'
import type { useReaderStore } from '@/stores/reader'
import { getPref, setPref } from '@/core/storage/prefs'
import { debouncedSave } from '@/core/storage/pendingSaves'

type ReaderStore = ReturnType<typeof useReaderStore>

const PREF_KEY = 'reader'

/**
 * Binds a reader store to the prefs KV: `hydrate()` applies the saved view
 * options + last page (call it before mounting the surface, inside the same
 * data/font await window, so there's no visible flash), and a debounced watch
 * persists changes off the render path. Best-effort — storage errors never
 * surface to the reader.
 *
 * Saves wait for `hydrate()` to read the stored prefs, so a failed read isn't
 * followed by a save of the defaults over them. `dispose()` writes a change still
 * inside the debounce window instead of dropping it, so a page turn or a layout
 * switch just before leaving the reader is kept.
 */
export function useReaderPersistence(reader: ReaderStore) {
  /**
   * Apply saved prefs. `skipPage` restores every view option *except* the last
   * page — pass it when the URL already names a location (a deep-link like /78 or
   * /page/50), so reopening that link is never snapped back to the last-read page.
   * The last page is only meaningful for the bare reader home (`/`).
   */
  async function hydrate({ skipPage = false }: { skipPage?: boolean } = {}): Promise<void> {
    let saved: Parameters<ReaderStore['restore']>[0] | undefined
    try {
      saved = await getPref(PREF_KEY, { strict: true })
    } catch (err) {
      console.error('Reader settings could not be loaded; saving is paused', err)
      return
    }
    if (saved) reader.restore(skipPage ? { ...saved, page: undefined } : saved)
    saver.open()
  }

  const saver = debouncedSave((snap: ReturnType<ReaderStore['snapshot']>) => setPref(PREF_KEY, snap), {
    open: false,
  })
  const stop = watch(
    () => reader.snapshot(),
    (snap) => saver.schedule(snap),
  )

  function dispose(): void {
    saver.dispose()
    stop()
  }

  return { hydrate, dispose }
}
