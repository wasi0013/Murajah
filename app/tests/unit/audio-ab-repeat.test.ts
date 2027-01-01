import { describe, it, expect } from 'vitest'
import {
  AB_NONE,
  setA,
  setB,
  toggleLoop,
  clearAb,
  abRegion,
  abLoopBack,
  abOnEnded,
  abOnJump,
  abReindex,
  abSecondsToEnd,
  abSliceOf,
  abUpcoming,
} from '@/core/audio/abRepeat'

const p = (index: number, time: number) => ({ index, time })

describe('AB-repeat reducer (decision 7, simplified interaction model)', () => {
  it('(a) set A then B starts looping immediately', () => {
    expect(setB(setA(AB_NONE, 0, 5), 0, 10)).toEqual({ a: p(0, 5), b: p(0, 10), loop: true })
  })

  it('setting A alone does not start a loop', () => {
    expect(setA(AB_NONE, 0, 5)).toEqual({ a: p(0, 5), b: null, loop: false })
  })

  it('(b) setting B alone loops from the beginning of its item to B immediately', () => {
    expect(setB(AB_NONE, 3, 8)).toEqual({ a: p(3, 0), b: p(3, 8), loop: true })
  })

  it('markers can be set in either order; the region is [min, max]', () => {
    const s = setA(setB(AB_NONE, 0, 3), 0, 8) // B first at 3, then A at 8
    expect(s.loop).toBe(true)
    expect(abRegion(s)).toEqual({ start: p(0, 3), end: p(0, 8) })
  })

  it('(d) tapping Loop with no markers loops the whole item playing', () => {
    expect(toggleLoop(AB_NONE, 2, 42)).toEqual({ a: p(2, 0), b: p(2, 42), loop: true })
  })

  it('(c) tapping Loop with only A set loops from A to the end of the item playing', () => {
    expect(toggleLoop(setA(AB_NONE, 2, 12), 2, 42)).toEqual({ a: p(2, 12), b: p(2, 42), loop: true })
  })

  it('toggleLoop is a no-op if duration is not known yet, or nothing is loaded', () => {
    const s = setA(AB_NONE, 0, 12)
    expect(toggleLoop(s, 0, 0)).toEqual(s)
    expect(toggleLoop(s, 0, NaN)).toEqual(s)
    expect(toggleLoop(AB_NONE, -1, 30)).toEqual(AB_NONE)
  })

  it('(e) toggling the loop off preserves the markers, and back on', () => {
    const looping = setB(setA(AB_NONE, 0, 5), 0, 10)
    const paused = toggleLoop(looping, 0, 100)
    expect(paused).toEqual({ a: p(0, 5), b: p(0, 10), loop: false })
    expect(toggleLoop(paused, 0, 100).loop).toBe(true)
  })

  it('(f) clear removes markers and stops the loop', () => {
    expect(clearAb()).toEqual({ a: null, b: null, loop: false })
  })

  it('re-arming A while looping keeps the loop and moves the marker', () => {
    expect(setA(setB(setA(AB_NONE, 0, 5), 0, 10), 0, 7)).toEqual({ a: p(0, 7), b: p(0, 10), loop: true })
  })

  it('BUG regression: setting B at currentTime 0 with no A does not arm a zero-width loop', () => {
    // Previously: a loop at a single instant, which pinned playback at the start.
    const s = setB(AB_NONE, 0, 0)
    expect(s).toEqual({ a: p(0, 0), b: p(0, 0), loop: false })
    expect(abRegion(s)).toBeNull()
  })

  it('BUG regression: setting A exactly at an existing B does not arm a zero-width loop', () => {
    const s = setA(setB(AB_NONE, 0, 8), 0, 8)
    expect(s.loop).toBe(false)
    expect(abRegion(s)).toBeNull()
  })

  it('BUG regression: toggling Loop on with A already sitting exactly at the end is a no-op', () => {
    const s = setA(AB_NONE, 0, 42)
    expect(toggleLoop(s, 0, 42)).toEqual(s)
  })

  it('a non-degenerate B right next to A still arms the loop normally', () => {
    const s = setB(setA(AB_NONE, 0, 5), 0, 5.01)
    expect(s.loop).toBe(true)
    expect(abRegion(s)).toEqual({ start: p(0, 5), end: p(0, 5.01) })
  })
})

describe('AB across items (BUG: A was dropped on the next ayah, and B there looped [0, B])', () => {
  it('A on one ayah and B on a later one loop the whole stretch between them', () => {
    const s = setB(setA(AB_NONE, 2, 1.5), 4, 3)
    expect(s.loop).toBe(true)
    expect(abRegion(s)).toEqual({ start: p(2, 1.5), end: p(4, 3) })
  })

  it('B on an earlier ayah than A still orders the region', () => {
    expect(abRegion(setB(setA(AB_NONE, 4, 1), 2, 3))).toEqual({ start: p(2, 3), end: p(4, 1) })
  })

  it('the same time on different items is a real region, not a zero-width one', () => {
    expect(setB(setA(AB_NONE, 1, 2), 2, 2).loop).toBe(true)
  })

  it('loops back to A once B is reached on its item, not before', () => {
    const s = setB(setA(AB_NONE, 2, 1.5), 4, 3)
    expect(abLoopBack(s, 2, 9)).toBeNull() // A's item, long past A's time
    expect(abLoopBack(s, 3, 9)).toBeNull() // a middle item
    expect(abLoopBack(s, 4, 2.9)).toBeNull()
    expect(abLoopBack(s, 4, 3)).toEqual(p(2, 1.5))
    expect(abLoopBack(s, 5, 0)).toEqual(p(2, 1.5)) // somehow past B's item
  })

  it('an item ending inside the region advances to the next one, whatever autoplay-next says', () => {
    const s = setB(setA(AB_NONE, 2, 1.5), 4, 3)
    expect(abOnEnded(s, 2)).toEqual({ advanceTo: 3 })
    expect(abOnEnded(s, 3)).toEqual({ advanceTo: 4 })
    expect(abOnEnded(s, 4)).toEqual({ wrapTo: p(2, 1.5) }) // B at (or past) the end of its file
  })

  it('prefetches the next item in the region, then the start item when wrapping', () => {
    const s = setB(setA(AB_NONE, 2, 1.5), 4, 3)
    expect(abUpcoming(s, 2)).toBe(3)
    expect(abUpcoming(s, 4)).toBe(2)
    expect(abUpcoming(setB(setA(AB_NONE, 0, 1), 0, 3), 0)).toBeNull() // wraps on itself
    expect(abUpcoming(setA(AB_NONE, 0, 1), 0)).toBeUndefined() // no loop: normal rules
  })

  it('the progress-bar slice covers just the part on the item shown', () => {
    const s = setB(setA(AB_NONE, 2, 1.5), 4, 3)
    expect(abSliceOf(s, 2, 10)).toEqual({ start: 1.5, end: 10 })
    expect(abSliceOf(s, 3, 6)).toEqual({ start: 0, end: 6 })
    expect(abSliceOf(s, 4, 8)).toEqual({ start: 0, end: 3 })
    expect(abSliceOf(s, 5, 8)).toBeNull()
  })

  it('next/prev keeps markers inside the region or with no region yet, clears them leaving it', () => {
    const s = setB(setA(AB_NONE, 2, 1.5), 4, 3)
    expect(abOnJump(s, 3)).toBe(s)
    expect(abOnJump(s, 5)).toEqual(AB_NONE)
    const loneA = setA(AB_NONE, 2, 1.5)
    expect(abOnJump(loneA, 6)).toBe(loneA) // skipping ahead to where B goes
  })

  it('shifts markers when played items are dropped, and drops a marker whose item went', () => {
    const s = setB(setA(AB_NONE, 6, 1), 8, 2)
    expect(abReindex(s, 5, 20)).toEqual({ a: p(1, 1), b: p(3, 2), loop: true })
    expect(abReindex(s, 7, 20)).toEqual({ a: null, b: p(1, 2), loop: false })
    expect(abReindex(s, 0, 8)).toEqual({ a: p(6, 1), b: null, loop: false }) // cut after item 7
  })
})

describe('abLoopBack (single item)', () => {
  const looping = setB(setA(AB_NONE, 0, 5), 0, 10)

  it('seeks back to region start once playback reaches the end', () => {
    expect(abLoopBack(looping, 0, 9.9)).toBeNull()
    expect(abLoopBack(looping, 0, 10)).toEqual(p(0, 5))
    expect(abLoopBack(looping, 0, 12)).toEqual(p(0, 5))
  })

  it('does nothing when looping is off, even with markers set', () => {
    expect(abLoopBack(toggleLoop(looping, 0, 100), 0, 11)).toBeNull()
  })

  it('does nothing when markers are incomplete', () => {
    expect(abLoopBack(setA(AB_NONE, 0, 5), 0, 100)).toBeNull()
  })

  it('is defensively safe against a degenerate zero-width region even if loop were somehow true', () => {
    const degenerate = { a: p(0, 3), b: p(0, 3), loop: true }
    expect(abLoopBack(degenerate, 0, 3)).toBeNull()
    expect(abLoopBack(degenerate, 0, 10)).toBeNull()
  })

  it('reports how long until B, only on B’s item and only while looping', () => {
    expect(abSecondsToEnd(looping, 0, 7.5)).toBe(2.5)
    expect(abSecondsToEnd(looping, 0, 10)).toBeNull()
    expect(abSecondsToEnd(toggleLoop(looping, 0, 100), 0, 7.5)).toBeNull()
    expect(abSecondsToEnd(setB(setA(AB_NONE, 0, 1), 2, 3), 0, 1)).toBeNull()
  })
})

describe('abOnEnded (item end)', () => {
  it('looping with a region on this item wraps to the region start', () => {
    expect(abOnEnded(setB(setA(AB_NONE, 0, 5), 0, 10), 0)).toEqual({ wrapTo: p(0, 5) })
  })

  it('no markers: lets the engine advance normally', () => {
    expect(abOnEnded(AB_NONE, 0)).toBeNull()
  })

  it('loop off (even with both markers set): lets the engine advance normally', () => {
    expect(abOnEnded(toggleLoop(setB(setA(AB_NONE, 0, 5), 0, 10), 0, 100), 0)).toBeNull()
  })

  it('only A set, no explicit Loop tap: does NOT force a loop on reaching the end', () => {
    // A lone A marker is just a bookmark until the user taps Loop or places B.
    expect(abOnEnded(setA(AB_NONE, 0, 4), 0)).toBeNull()
  })
})
