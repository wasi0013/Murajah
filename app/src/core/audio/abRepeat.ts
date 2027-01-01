/**
 * AB-repeat state machine (decision 7), pure half.
 *
 * The reducer owns the marker/loop *state*; the engine (7.1.2) owns the timeline
 * effects (seeking, loading). A marker is a point in the *queue* — which item, and
 * how far into it — not just a time. Verse grain plays one short file per ayah, so
 * markers that were bare times could only loop part of a single ayah: A was thrown
 * away as soon as playback moved on, and B on the next ayah then looped [0, B]
 * there. Now A on ayah 3 and B on ayah 5 loops 3 to 5.
 *
 * Simplified interaction model, all confirmed:
 *   a) set A then B (either order) → looping starts immediately, region [min, max].
 *   b) set B alone (no A yet) → loops from the start of B's item to B immediately —
 *      no separate "tap Loop" step needed, since "loop the start of this" is the
 *      common case and A is awkward to place exactly at 0.
 *   c) set A alone, then tap Loop → loops from A to the end of the item playing
 *      (no need to wait for it to finish playing first).
 *   d) tap Loop with no markers at all → loops the whole item playing.
 *   e) the loop can be toggled off while the A/B markers stay put, and back on.
 *   f) clear removes the markers and stops the loop.
 *
 * Markers may be set in either order; the *region* is always `[min, max]`. Whenever
 * `loop` is true, both `a` and `b` are guaranteed non-null (every transition that
 * sets `loop: true` fills both markers in the same step) — callers can rely on this
 * instead of re-checking.
 */

/** A position in the queue: the item's index and seconds into it. */
export interface AbPoint {
  index: number
  time: number
}

export interface AbState {
  /** Point A, or null if unset. */
  a: AbPoint | null
  /** Point B, or null if unset. */
  b: AbPoint | null
  /** Whether looping is active (markers are preserved when this is off). */
  loop: boolean
}

export interface AbRegion {
  start: AbPoint
  end: AbPoint
}

export const AB_NONE: AbState = { a: null, b: null, loop: false }

function compare(p: AbPoint, q: AbPoint): number {
  return p.index - q.index || p.time - q.time
}

function point(index: number, time: number): AbPoint {
  return { index, time: Math.max(0, time) }
}

/**
 * Whether `[a, b]` (order-independent) spans a real, non-empty stretch. `a` equal
 * to `b` (e.g. B tapped at `currentTime === 0` with no A set yet, defaulting A to
 * the same instant) has nothing to play between the two points, so arming a "loop"
 * there would just pin playback at a single instant forever rather than looping
 * anything. Guarded here, at the one place regions are constructed, rather than in
 * every caller.
 */
function isLoopableRegion(a: AbPoint, b: AbPoint): boolean {
  return compare(a, b) !== 0
}

/**
 * Set/replace point A. Marking A alone never starts a loop on its own (the user
 * must explicitly tap Loop, or place B, per the module doc) — unless B is already
 * set, in which case both markers are now in place and looping starts (behaviour a)
 * — unless that would make a zero-width region, in which case the marker still
 * moves but looping doesn't arm on a region with nothing to loop.
 */
export function setA(s: AbState, index: number, time: number): AbState {
  const a = point(index, time)
  return { a, b: s.b, loop: s.b !== null && isLoopableRegion(a, s.b) }
}

/**
 * Set/replace point B. Starts looping immediately (if A isn't set yet, the region
 * starts at the beginning of B's item — behaviour b; if A is already set, [A, B] —
 * behaviour a) — unless that would make a zero-width region (see
 * `isLoopableRegion`), in which case the marker still moves but looping doesn't arm.
 */
export function setB(s: AbState, index: number, time: number): AbState {
  const b = point(index, time)
  const a = s.a ?? point(index, 0)
  return { a, b, loop: isLoopableRegion(a, b) }
}

/**
 * Toggle looping. Turning off just flips the flag, preserving markers (behaviour e).
 * Turning on fills in whichever marker is missing so a region always exists right
 * away, from the item playing: no markers → the whole item (d); A only → [A, the
 * item's end] (c); B only → [the item's start, B] (mirrors b). `duration` may be
 * 0/NaN before metadata has loaded, or the resulting region may be zero-width (e.g.
 * A already sitting exactly at the end) — in either case there's nothing sensible
 * to loop against yet, so this is a no-op.
 */
export function toggleLoop(s: AbState, index: number, duration: number): AbState {
  if (s.loop) return { ...s, loop: false }
  if (index < 0 || !(duration > 0)) return s
  const a = s.a ?? point(index, 0)
  const b = s.b ?? point(index, duration)
  if (!isLoopableRegion(a, b)) return s
  return { a, b, loop: true }
}

/** Clear both markers and stop looping (behaviour f). */
export function clearAb(): AbState {
  return { ...AB_NONE }
}

/**
 * The normalised loop region, or null when not both markers are set or they'd
 * produce a zero-width region (see `isLoopableRegion`) — the single choke point
 * every region-dependent function reads through, so a degenerate region can't
 * sneak past one guarded caller and pin playback in another.
 */
export function abRegion(s: AbState): AbRegion | null {
  if (!s.a || !s.b || !isLoopableRegion(s.a, s.b)) return null
  return compare(s.a, s.b) < 0 ? { start: s.a, end: s.b } : { start: s.b, end: s.a }
}

/** The active loop's region, or null when not looping. */
function activeRegion(s: AbState): AbRegion | null {
  return s.loop ? abRegion(s) : null
}

/**
 * The part of the region inside item `index`, in seconds, for the progress bar —
 * all of it for an item in the middle of a multi-item region.
 */
export function abSliceOf(s: AbState, index: number, duration: number): { start: number; end: number } | null {
  const region = abRegion(s)
  if (!region || index < region.start.index || index > region.end.index || !(duration > 0)) return null
  const start = index === region.start.index ? region.start.time : 0
  const end = index === region.end.index ? Math.min(region.end.time, duration) : duration
  return end > start ? { start, end } : null
}

/**
 * During playback (`timeupdate`, or the engine's precise timer): where to jump
 * back to, or null to keep playing. Loops back to the region start once playback
 * reaches the region end — or has somehow got past its item.
 */
export function abLoopBack(s: AbState, index: number, currentTime: number): AbPoint | null {
  const region = activeRegion(s)
  if (!region) return null
  const { end } = region
  return index > end.index || (index === end.index && currentTime >= end.time) ? region.start : null
}

/**
 * Seconds of playback left before the loop end, while playing the item it's on;
 * null otherwise. Lets the engine stop at B on time instead of up to one
 * `timeupdate` (about a quarter second, more at 2×) past it.
 */
export function abSecondsToEnd(s: AbState, index: number, currentTime: number): number | null {
  const region = activeRegion(s)
  if (!region || index !== region.end.index || currentTime >= region.end.time) return null
  return region.end.time - currentTime
}

/**
 * When item `index` ends: what an active loop wants instead of the normal advance.
 * - The loop ends on (or before) this item → wrap to the region start (also covers
 *   `ended` firing before `timeupdate` caught the crossing).
 * - The loop goes on past this item → play the next one, whatever autoplay-next
 *   says: the user asked for the whole region.
 * - No active loop → null: let the engine advance normally. (A lone A-marker, not
 *   yet turned into a loop, is just a bookmark — it does not force looping.)
 */
export function abOnEnded(s: AbState, index: number): { wrapTo: AbPoint } | { advanceTo: number } | null {
  const region = activeRegion(s)
  if (!region) return null
  if (index >= region.end.index || index < region.start.index) return { wrapTo: region.start }
  return { advanceTo: index + 1 }
}

/**
 * The item an active loop plays after `index` (for prefetch): the next one inside
 * the region, or the start's item when wrapping. Null when wrapping stays on the
 * same item (nothing to fetch); undefined when there's no active loop, meaning the
 * normal transport rules apply.
 */
export function abUpcoming(s: AbState, index: number): number | null | undefined {
  const region = activeRegion(s)
  if (!region) return undefined
  if (index >= region.start.index && index < region.end.index) return index + 1
  return region.start.index === index ? null : region.start.index
}

/**
 * Markers after a manual jump (next/prev) to `index`: kept when it lands inside
 * the region, or when there's no region yet (a lone A survives skipping ahead to
 * where B goes); cleared when it leaves the region, so next/prev is still the way
 * out of a loop rather than being yanked straight back into it.
 */
export function abOnJump(s: AbState, index: number): AbState {
  const region = abRegion(s)
  if (!region) return s
  return index >= region.start.index && index <= region.end.index ? s : clearAb()
}

/**
 * Markers after the queue changed under them: `dropped` items removed from the
 * front (indices shift down) and/or the queue cut to `length`. A marker whose
 * item is gone is removed, and with it the loop.
 */
export function abReindex(s: AbState, dropped: number, length: number): AbState {
  const move = (p: AbPoint | null) => {
    if (!p) return null
    const index = p.index - dropped
    return index >= 0 && index < length ? { index, time: p.time } : null
  }
  const a = move(s.a)
  const b = move(s.b)
  const lost = (s.a !== null && a === null) || (s.b !== null && b === null)
  return { a, b, loop: s.loop && !lost }
}
