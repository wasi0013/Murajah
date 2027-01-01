/**
 * "The first screen of real content is up" — the point after which background
 * network work (service-worker precache, idle chunk warm-ups) may start.
 *
 * On a slow link every byte fetched before the first Quran page competes with
 * the page's own data and font. Work that only pays off later waits for this
 * signal instead of starting at mount. Views that know when their content is on
 * screen call `markFirstContent()` (the reader does, once its current page is
 * ready); every other route falls back to a timeout, so nothing waits forever.
 */

let resolveFirstContent: () => void = () => {}
const firstContent = new Promise<void>((resolve) => {
  resolveFirstContent = resolve
})

/** Signal that the first screen of content is rendered. Idempotent. */
export function markFirstContent(): void {
  resolveFirstContent()
}

/**
 * Resolves once first content is marked, or after `fallbackMs` (routes that
 * never mark it), and then once the main thread is idle.
 */
export function afterFirstContent(fallbackMs = 10_000): Promise<void> {
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, fallbackMs))
  return Promise.race([firstContent, timeout]).then(
    () =>
      new Promise<void>((resolve) => {
        if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 2000 })
        else setTimeout(resolve, 1)
      }),
  )
}
