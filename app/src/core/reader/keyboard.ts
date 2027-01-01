/**
 * Map a keyboard key to a page delta. Direction-aware: callers pass the UI text
 * direction so the arrows match the on-screen prev/next buttons (which flip
 * with `dir`, see usePagerIcons). In LTR the left arrow is previous; in RTL the
 * right arrow is. PageUp/PageDown are semantic (previous/next) and not mirrored.
 */
export function keyToPageDelta(key: string, rtl: boolean): -1 | 0 | 1 {
  switch (key) {
    case 'ArrowLeft':
      return rtl ? 1 : -1
    case 'ArrowRight':
      return rtl ? -1 : 1
    case 'PageDown':
      return 1
    case 'PageUp':
      return -1
    default:
      return 0
  }
}
