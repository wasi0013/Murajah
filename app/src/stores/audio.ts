import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { AB_NONE, abReindex, abSliceOf, type AbState } from '@/core/audio/abRepeat'
import { DEFAULT_PAGE_RECITER, DEFAULT_VERSE_RECITER } from '@/core/audio/defaults'
import type { PlaylistItem } from '@/core/audio/playlist'
import type { PlaybackScope } from '@/core/audio/scope'
import type { AudioGrain } from '@/core/audio/types'

/**
 * Audio playback state — the single source of truth the engine (`useAudioEngine`)
 * drives and the player UI renders. Split into a **prefs** slice (persisted: grain,
 * reciters, speed — see 7.3) and a **transient** playback slice (playlist, cursor,
 * time) that resets each session. The `<audio>` element itself lives in the engine,
 * above the views, so switching reader ↔ mushaf never tears playback down.
 */
export const useAudioStore = defineStore('audio', () => {
  // —— Prefs (persisted) ————————————————————————————————————————————————
  const grain = ref<AudioGrain>('verse')
  const verseReciterId = ref(DEFAULT_VERSE_RECITER)
  const pageReciterId = ref(DEFAULT_PAGE_RECITER)
  const speed = ref(1)
  const repeatCount = ref(1)
  const spaced = ref(false)
  const autoNext = ref(true)
  const loopPlaylist = ref(false)
  /** Follow the recited ayah/page: scroll it into view in the reader + tafsir. */
  const autoScroll = ref(true)
  /** Bookmark of the last scope Listen played — powers its "continue" shortcut. */
  const lastListenScope = ref<PlaybackScope | null>(null)

  // —— Transient playback ———————————————————————————————————————————————
  /** Shallow: items are replaced wholesale, never mutated in place. */
  const playlist = shallowRef<PlaylistItem[]>([])
  const index = ref(-1)
  const isPlaying = ref(false)
  const loading = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const ab = ref<AbState>({ ...AB_NONE })
  /** Whether the mini-player is on screen. */
  const open = ref(false)
  /**
   * Whether the open player is shrunk to its floating button. Kept here, not in
   * the player, so it stays minimized across views; closing the player clears it,
   * so the next one always opens full size.
   */
  const minimized = ref(false)
  // Closing also forgets the queue (every close path stops or has nothing playing
  // first). It used to stay: reopened on another page, Play resumed the old page's
  // queue instead of starting the one on screen.
  watch(open, (isOpen) => {
    if (isOpen) return
    minimized.value = false
    reset()
  })
  /**
   * The `name` (e.g. `'NotAllowedError'`) of the most recent rejected `play()`
   * call, or null. The engine clears this at the start of every play attempt and
   * sets it on rejection instead of swallowing the promise silently — otherwise
   * `loading` had nothing to ever clear it back to false, leaving a stuck spinner
   * with no visible sign playback had actually stopped (see `useAudioEngine`).
   */
  const lastPlayError = ref<string | null>(null)

  const current = computed<PlaylistItem | null>(() => playlist.value[index.value] ?? null)
  /** The active ayah (verse grain only) — drives the reader highlight. */
  const activeVerse = computed(() => (current.value?.kind === 'verse' ? (current.value.verse ?? null) : null))
  /** The active page, whichever grain (verse items carry their page too). */
  const activePage = computed(() => current.value?.page?.page ?? current.value?.verse?.page ?? null)
  const hasNext = computed(() => index.value < playlist.value.length - 1)
  const hasPrev = computed(() => index.value > 0)
  /** The loop region's part on the item playing, in seconds (the progress-bar overlay). */
  const region = computed(() => abSliceOf(ab.value, index.value, duration.value))
  const progress = computed(() => (duration.value > 0 ? currentTime.value / duration.value : 0))

  function setPlaylist(items: PlaylistItem[]) {
    playlist.value = items
    index.value = items.length ? 0 : -1
    currentTime.value = 0
    duration.value = 0
  }

  /**
   * Extend the queue without touching the cursor or the item playing — the
   * reader/mushaf lookahead (see `AudioHost`) appends the next page's items so
   * the page boundary is an ordinary in-list advance, not a silent async gap.
   */
  function appendPlaylist(items: PlaylistItem[]) {
    if (items.length) playlist.value = [...playlist.value, ...items]
  }

  /** Drop everything from `length` on (never the item playing — callers check). */
  function trimPlaylist(length: number) {
    if (length >= 1 && length < playlist.value.length && index.value < length) {
      playlist.value = playlist.value.slice(0, length)
      ab.value = abReindex(ab.value, 0, length)
    }
  }

  /**
   * Drop the first `n` items (already played), keeping the cursor on the same
   * item. Used once playback crosses into a lookahead page, so the queue stays
   * one page long — bounded, and `prev` stays within the page in view.
   */
  function dropBefore(n: number) {
    if (n > 0 && n <= index.value) {
      playlist.value = playlist.value.slice(n)
      index.value -= n
      ab.value = abReindex(ab.value, n, playlist.value.length)
    }
  }

  function reset() {
    setPlaylist([])
    isPlaying.value = false
    loading.value = false
    ab.value = { ...AB_NONE }
    lastPlayError.value = null
  }

  return {
    // prefs
    grain,
    verseReciterId,
    pageReciterId,
    speed,
    repeatCount,
    spaced,
    autoNext,
    loopPlaylist,
    autoScroll,
    lastListenScope,
    // playback
    playlist,
    index,
    isPlaying,
    loading,
    currentTime,
    duration,
    ab,
    open,
    minimized,
    lastPlayError,
    // derived
    current,
    activeVerse,
    activePage,
    hasNext,
    hasPrev,
    region,
    progress,
    // actions
    setPlaylist,
    appendPlaylist,
    trimPlaylist,
    dropBefore,
    reset,
  }
})
