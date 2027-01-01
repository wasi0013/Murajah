import { watch } from 'vue'
import { useAudioStore } from '@/stores/audio'
import { loadAudioPrefs, saveAudioPrefs, type StoredAudioPrefs } from '@/core/storage/userData'
import { debouncedSave, type DebouncedSave } from '@/core/storage/pendingSaves'
import { PAGE_RECITERS, VERSE_RECITERS } from '@/core/audio/reciters'
import type { AudioGrain } from '@/core/audio/types'

const SPEEDS = new Set([0.5, 0.75, 1, 1.25, 1.5, 2])

type AudioStore = ReturnType<typeof useAudioStore>

/**
 * One binding per store, for the app's lifetime (App.vue hydrates it at start;
 * Today, Listen and the reader/mushaf's `AudioHost` share it). It used to be one
 * per mounted view, and the reader's mounts only when the player opens: a setting
 * changed before that first load landed was overwritten by the stored value, and
 * closing the player inside the load dropped the change, since a closed saver
 * holds rather than writes and the view's dispose then threw it away. Keyed off
 * the store instance, not the module, so tests that spin up a fresh pinia still
 * get a real hydrate. A failed load is forgotten, so the next `hydrate()` retries.
 */
interface Binding {
  saver: DebouncedSave<StoredAudioPrefs>
  hydrated: Promise<boolean> | null
}
const bindings = new WeakMap<object, Binding>()

function snapshot(store: AudioStore): StoredAudioPrefs {
  return {
    grain: store.grain,
    verseReciterId: store.verseReciterId,
    pageReciterId: store.pageReciterId,
    speed: store.speed,
    repeatCount: store.repeatCount,
    spaced: store.spaced,
    autoNext: store.autoNext,
    loopPlaylist: store.loopPlaylist,
    autoScroll: store.autoScroll,
    // Spread to a plain object — like the wrapper itself, proxy-safe for
    // structured clone (IndexedDB can choke silently on a reactive Proxy).
    lastListenScope: store.lastListenScope ? { ...store.lastListenScope } : undefined,
  }
}

function bind(store: AudioStore): Binding {
  let binding = bindings.get(store)
  if (binding) return binding
  const saver = debouncedSave(saveAudioPrefs, { open: false })
  watch(() => snapshot(store), (prefs) => saver.schedule(prefs))
  binding = { saver, hydrated: null }
  bindings.set(store, binding)
  return binding
}

/**
 * Binds the audio store's **preference** slice to IndexedDB (7.3): grain, the two
 * reciters, speed, repeat-count/spaced-drill, and the autoplay-next/loop-playlist
 * toggles. Transient playback (playlist, cursor, time) is deliberately never
 * persisted — a fresh session starts clean. Hydration validates stored ids against
 * the current registries so a removed reciter falls back to the default.
 * Best-effort; storage errors never surface. Saves wait for the stored prefs to
 * be read, so a failed read can't be followed by a save of the defaults.
 */
export function useAudioPersistence(store = useAudioStore()) {
  const binding = bind(store)

  /** Resolves whether the stored prefs were loaded (and saving is on). */
  function hydrate(): Promise<boolean> {
    return (binding.hydrated ??= applyStored().then((loaded) => {
      if (loaded) binding.saver.open()
      else binding.hydrated = null
      return loaded
    }))
  }

  async function applyStored(): Promise<boolean> {
    const before = snapshot(store)
    let prefs: StoredAudioPrefs
    try {
      prefs = await loadAudioPrefs({ strict: true })
    } catch (err) {
      console.error('Audio settings could not be loaded; saving is paused', err)
      return false
    }
    // A setting the listener changed while this loaded is newer than the stored one.
    const untouched = <K extends keyof StoredAudioPrefs>(key: K) => store[key] === before[key]
    if (untouched('grain') && (prefs.grain === 'verse' || prefs.grain === 'page')) {
      store.grain = prefs.grain as AudioGrain
    }
    if (untouched('verseReciterId') && prefs.verseReciterId && VERSE_RECITERS.some((r) => r.id === prefs.verseReciterId)) {
      store.verseReciterId = prefs.verseReciterId
    }
    if (untouched('pageReciterId') && prefs.pageReciterId && PAGE_RECITERS.some((r) => r.id === prefs.pageReciterId)) {
      store.pageReciterId = prefs.pageReciterId
    }
    if (untouched('speed') && typeof prefs.speed === 'number' && SPEEDS.has(prefs.speed)) store.speed = prefs.speed
    if (
      untouched('repeatCount') &&
      typeof prefs.repeatCount === 'number' &&
      prefs.repeatCount >= 1 &&
      prefs.repeatCount <= 9
    ) {
      store.repeatCount = prefs.repeatCount
    }
    if (untouched('spaced') && typeof prefs.spaced === 'boolean') store.spaced = prefs.spaced
    if (untouched('autoNext') && typeof prefs.autoNext === 'boolean') store.autoNext = prefs.autoNext
    if (untouched('loopPlaylist') && typeof prefs.loopPlaylist === 'boolean') store.loopPlaylist = prefs.loopPlaylist
    if (untouched('autoScroll') && typeof prefs.autoScroll === 'boolean') store.autoScroll = prefs.autoScroll
    if (store.lastListenScope === null && prefs.lastListenScope) store.lastListenScope = prefs.lastListenScope
    return true
  }

  /**
   * Write a still-debounced change now — closing the mini-player or navigating
   * away right after toggling a setting. The binding itself outlives the view.
   */
  function dispose(): void {
    binding.saver.flush()
  }

  return { hydrate, dispose }
}
