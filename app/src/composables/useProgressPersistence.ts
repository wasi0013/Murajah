import { effectScope, watch } from 'vue'
import { useProgressStore } from '@/stores/progress'
import { loadProgress, saveProgress, type Progress } from '@/core/storage/userData'
import { debouncedSave, type DebouncedSave } from '@/core/storage/pendingSaves'

/**
 * Binds the progress store to IndexedDB. `progress` isn't only mutated by the
 * view that happens to be mounted — `useListeningTime` (App.vue) ticks it every
 * second for as long as audio plays, from *any* route, precisely so listening
 * keeps counting across navigation. A watcher that lived and died with each
 * view (the old design) meant any route that forgot to instantiate this
 * composable — Listen, browsing Contents, Settings, … — silently had no save
 * path: seconds ticked in memory, then vanished the moment some other view's
 * `hydrate()` next overwrote the store from the last snapshot that *did* get
 * saved. So this now hydrates and watches **once per app run**, not once per
 * view: `hydrate()` is idempotent — the first caller (App.vue, at startup)
 * performs the real load and starts the debounced save watcher; every other
 * caller (each view's own "load progress before accruing rewards/milestones"
 * call) just awaits that same resolved promise. The watcher then lives for the
 * app's lifetime, so a route without its own hydrate() call is still covered.
 *
 * The watcher runs inside a **detached `effectScope`**, not directly inside
 * whichever component's `setup()` calls `hydrate()` first. Vue auto-stops any
 * `watch()` created during a component's `setup()` when that component
 * unmounts — relying on App.vue (which never unmounts) always winning the
 * race to call `hydrate()` first is fragile, and any other route that beat it
 * here (or a future refactor of App.vue's own mount order) would silently
 * lose the save path the moment it unmounted, with the idempotent guard then
 * permanently blocking a replacement watcher for the rest of the session. See
 * `useDayLogPersistence.ts`'s doc comment, where a real mount-unmount-mount
 * sequence (`tests/e2e/mark-page.spec.ts`) caught exactly this for that
 * sibling composable.
 *
 * Saves stay closed until a load succeeds (see `pendingSaves.ts`). A failed
 * read leaves the store empty, and the listening-time tick alone would then
 * write that empty state over the user's whole memorization record within a
 * second. The failed load is forgotten, so the next `hydrate()` tries again.
 *
 * `dispose()` is kept only so existing call sites don't need to change — there
 * is nothing left to tear down per view.
 */
let hydrated: Promise<boolean> | null = null
let stopWatcher: (() => void) | null = null
let saver: DebouncedSave<Progress> | null = null

export function useProgressPersistence(progress = useProgressStore()) {
  /** Resolves whether the stored state was loaded (and saving is on). */
  function hydrate(): Promise<boolean> {
    // Start the debounced watcher before the load resolves, not after: a
    // change landing while `loadProgress()` is still in flight must still be
    // captured, and starting first only ever means it schedules a save of
    // whatever `setAll` is about to overwrite anyway — never a lost write.
    if (!stopWatcher) {
      const scope = effectScope(true)
      const save = (saver = debouncedSave(saveProgress, { open: false }))
      stopWatcher = () => scope.stop()
      scope.run(() => {
        watch(
          () => progress.snapshot(),
          (snap) => save.schedule(snap),
          { deep: true },
        )
      })
    }
    return (hydrated ??= loadProgress({ strict: true }).then(
      (p) => {
        progress.setAll(p)
        saver?.open()
        return true
      },
      (err) => {
        hydrated = null
        console.error('Progress could not be loaded; saving is paused', err)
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
export function __resetProgressPersistence(): void {
  stopWatcher?.()
  stopWatcher = null
  hydrated = null
  saver?.cancel()
  saver = null
}
