// The one debounced-save shape every persistence composable uses, plus the
// page-hide flush they all share.
//
// A debounce timer is a promise that the write happens *later*, and two things
// break that promise. A mobile OS freezes timers as soon as the app goes to the
// background and may kill it there, so a change made just before switching
// apps was lost. And a view that unmounted inside the window used to cancel
// its timer outright. So every pending save is written immediately when the
// page is hidden or unloaded, and when its owner disposes.
//
// A saver also starts **closed** when its owner still has to load what it will
// later write back. Until `open()` (called after a successful load), scheduled
// values are held, never written: a load that failed left the store empty, and
// writing that empty state would replace the user's real record.

const flushers = new Set<() => void>()
let listening = false

function flushAll(): void {
  for (const flush of [...flushers]) flush()
}

function listen(): void {
  if (listening || typeof document === 'undefined') return
  listening = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAll()
  })
  window.addEventListener('pagehide', flushAll)
}

/** Run `flush` whenever the page is hidden or unloaded. Returns the unregister function. */
export function onPageHide(flush: () => void): () => void {
  listen()
  flushers.add(flush)
  return () => flushers.delete(flush)
}

/** Write every pending save now (what a page-hide does). */
export function flushPendingSaves(): void {
  flushAll()
}

export interface DebouncedSave<T> {
  /** Queue `value`, replacing any value still waiting. */
  schedule(value: T): void
  /** Write the waiting value now, if the saver is open. */
  flush(): void
  /** Allow writes (the owner's load succeeded). A value queued meanwhile goes out after one more debounce. */
  open(): void
  /** Flush, then stop listening for page-hide. For a per-view owner's unmount. */
  dispose(): void
  /** Drop the waiting value without writing it, and stop listening (test resets). */
  cancel(): void
}

export function debouncedSave<T>(
  write: (value: T) => unknown,
  { delay = 300, open: startOpen = true }: { delay?: number; open?: boolean } = {},
): DebouncedSave<T> {
  let isOpen = startOpen
  let timer: ReturnType<typeof setTimeout> | undefined
  // Boxed: `null` is a real value to save (a cleared plan).
  let waiting: { value: T } | null = null

  function flush(): void {
    clearTimeout(timer)
    timer = undefined
    if (!waiting || !isOpen) return
    const { value } = waiting
    waiting = null
    void write(value)
  }

  function arm(): void {
    clearTimeout(timer)
    timer = setTimeout(flush, delay)
  }

  const unregister = onPageHide(flush)

  return {
    schedule(value) {
      waiting = { value }
      arm()
    },
    flush,
    open() {
      isOpen = true
      if (waiting) arm()
    },
    dispose() {
      flush()
      unregister()
    },
    cancel() {
      clearTimeout(timer)
      timer = undefined
      waiting = null
      unregister()
    },
  }
}
