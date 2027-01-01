import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { setActivePinia, createPinia } from 'pinia'
import { IDBFactory } from 'fake-indexeddb'
import { loadAudioPrefs, saveAudioPrefs, _resetUserDataDb } from '@/core/storage/userData'
import { useAudioPersistence } from '@/composables/useAudioPersistence'
import { useAudioStore } from '@/stores/audio'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  _resetUserDataDb()
  setActivePinia(createPinia())
})

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('audio prefs storage', () => {
  it('round-trips grain, reciters, and speed through IndexedDB', async () => {
    await saveAudioPrefs({ grain: 'page', verseReciterId: 'alafasy', pageReciterId: 'husary', speed: 1.5 })
    expect(await loadAudioPrefs()).toEqual({
      grain: 'page',
      verseReciterId: 'alafasy',
      pageReciterId: 'husary',
      speed: 1.5,
    })
  })

  it('round-trips repeat-count, spaced-drill, autoplay-next, and loop-playlist', async () => {
    await saveAudioPrefs({ repeatCount: 4, spaced: true, autoNext: false, loopPlaylist: true })
    expect(await loadAudioPrefs()).toEqual({
      repeatCount: 4,
      spaced: true,
      autoNext: false,
      loopPlaylist: true,
    })
  })

  it('returns an empty object when nothing is stored', async () => {
    expect(await loadAudioPrefs()).toEqual({})
  })
})

describe('useAudioPersistence', () => {
  it('persists a preference change (debounced) and hydrates it back', async () => {
    const store = useAudioStore()
    const p = useAudioPersistence(store)
    await p.hydrate() // every mount point hydrates first; saves wait for it
    store.grain = 'page'
    store.verseReciterId = 'ali_jaber'
    store.speed = 0.75
    store.autoScroll = false
    await tick(360) // past the 300ms debounce
    p.dispose()

    // A fresh store hydrates the persisted values.
    setActivePinia(createPinia())
    const store2 = useAudioStore()
    await useAudioPersistence(store2).hydrate()
    expect(store2.grain).toBe('page')
    expect(store2.verseReciterId).toBe('ali_jaber')
    expect(store2.speed).toBe(0.75)
    expect(store2.autoScroll).toBe(false)
  })

  it('persists repeat-count, spaced-drill, autoplay-next, and loop-playlist (bug: these used to silently reset every reload)', async () => {
    const store = useAudioStore()
    const p = useAudioPersistence(store)
    await p.hydrate() // every mount point hydrates first; saves wait for it
    store.repeatCount = 3
    store.spaced = true
    store.autoNext = false
    store.loopPlaylist = true
    await tick(360)
    p.dispose()

    setActivePinia(createPinia())
    const store2 = useAudioStore()
    await useAudioPersistence(store2).hydrate()
    expect(store2.repeatCount).toBe(3)
    expect(store2.spaced).toBe(true)
    expect(store2.autoNext).toBe(false)
    expect(store2.loopPlaylist).toBe(true)
  })

  it('ignores an out-of-range repeat-count on hydrate', async () => {
    await saveAudioPrefs({ repeatCount: 42 })
    const store = useAudioStore()
    const before = store.repeatCount
    await useAudioPersistence(store).hydrate()
    expect(store.repeatCount).toBe(before)
  })

  it('ignores an unknown reciter id and an invalid speed on hydrate', async () => {
    await saveAudioPrefs({ verseReciterId: 'ghost-qari', speed: 3.3 })
    const store = useAudioStore()
    const before = { reciter: store.verseReciterId, speed: store.speed }
    await useAudioPersistence(store).hydrate()
    expect(store.verseReciterId).toBe(before.reciter) // unchanged — id not in registry
    expect(store.speed).toBe(before.speed) // unchanged — speed not allowed
  })

  it('round-trips the last-listened scope', async () => {
    const store = useAudioStore()
    const p = useAudioPersistence(store)
    await p.hydrate() // every mount point hydrates first; saves wait for it
    store.lastListenScope = { kind: 'surah', surah: 25 }
    await tick(360)
    p.dispose()

    setActivePinia(createPinia())
    const store2 = useAudioStore()
    await useAudioPersistence(store2).hydrate()
    expect(store2.lastListenScope).toEqual({ kind: 'surah', surah: 25 })
  })

  it('never persists transient playback state', async () => {
    const store = useAudioStore()
    const p = useAudioPersistence(store)
    await p.hydrate() // every mount point hydrates first; saves wait for it
    store.index = 5
    store.currentTime = 42
    await tick(360)
    p.dispose()
    const stored = await loadAudioPrefs()
    expect(stored).not.toHaveProperty('index')
    expect(stored).not.toHaveProperty('currentTime')
  })

  it('flushes a still-debounced change on dispose instead of dropping it (BUG: closing the mini-player right after toggling loop-list silently discarded it)', async () => {
    const store = useAudioStore()
    const p = useAudioPersistence(store)
    await p.hydrate() // every mount point hydrates first; saves wait for it
    store.loopPlaylist = true
    await nextTick() // let the watcher's (pre-flush, not synchronous) callback run
    p.dispose() // well within the 300ms debounce — nothing has saved yet
    // Give the fire-and-forget flush's IndexedDB round-trip a tick to land.
    await tick(20)
    expect(await loadAudioPrefs()).toMatchObject({ loopPlaylist: true })
  })

  it('keeps a setting changed while the stored prefs were still loading (BUG: the load overwrote it)', async () => {
    await saveAudioPrefs({ loopPlaylist: false, speed: 0.75 })
    const store = useAudioStore()
    const loaded = useAudioPersistence(store).hydrate()
    store.loopPlaylist = true // the player opened and was toggled before the read landed
    expect(await loaded).toBe(true)
    expect(store.loopPlaylist).toBe(true)
    expect(store.speed).toBe(0.75) // untouched settings still come from storage
    await tick(360)
    expect(await loadAudioPrefs()).toMatchObject({ loopPlaylist: true, speed: 0.75 })
  })

  it('saves a change made just before the view closed, even while the load was in flight (BUG: it was dropped)', async () => {
    await saveAudioPrefs({ verseReciterId: 'ali_jaber' })
    const store = useAudioStore()
    const p = useAudioPersistence(store)
    const loaded = p.hydrate()
    store.loopPlaylist = true
    await nextTick()
    p.dispose() // the reader's player closed inside the load
    await loaded
    await tick(360)
    // Saved, and without clobbering the stored reciter with the default.
    expect(await loadAudioPrefs()).toMatchObject({ loopPlaylist: true, verseReciterId: 'ali_jaber' })
  })

  it('does not re-apply storage on a second hydrate of the same store (BUG: reopening the player on another view reverted a just-made change back to the last saved value)', async () => {
    await saveAudioPrefs({ loopPlaylist: false })
    const store = useAudioStore()
    const p = useAudioPersistence(store)
    await p.hydrate() // first mount, e.g. Today — loads the stored `false`
    expect(store.loopPlaylist).toBe(false)

    store.loopPlaylist = true // live change, not saved yet (debounce pending)
    await useAudioPersistence(store).hydrate() // second mount of a different view, same store

    expect(store.loopPlaylist).toBe(true) // must not have been reverted to the stale stored value
    p.dispose()
  })
})
