/**
 * Whether `el` (or the run from `el` to `last`, e.g. a verse's first and last
 * words) is even partly outside the part of the screen the reader can actually see:
 * its scroll container's box, not the whole window. The content pane already
 * ends above the docked audio player and the mobile tab bar (App.vue), so a
 * verse behind either one counts as out of view. Measuring against the window
 * missed exactly those, and audio auto-scroll never moved to the verse playing
 * under the player.
 */
export function isOutOfView(el: HTMLElement, last: HTMLElement = el): boolean {
  let top = 0
  let bottom = window.innerHeight
  for (let p = el.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && p.scrollHeight > p.clientHeight) {
      const box = p.getBoundingClientRect()
      top = Math.max(top, box.top)
      bottom = Math.min(bottom, box.bottom)
      break
    }
  }
  return el.getBoundingClientRect().top < top || last.getBoundingClientRect().bottom > bottom
}
