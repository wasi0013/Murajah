/**
 * Today player orchestration — the seam between `TodayAudioPlayer` and the
 * engine. Sibling to `useQariPlayer`/`useListenPlayer`, same singleton engine
 * and store, but fed one of Today's own lists: a page set (new / revision /
 * weak-reinforcement — always page grain, per the daily task queue) or a verse
 * set (the habit builder's verses of the day — always verse grain, since it's
 * inherently verse-scoped and may cross page/surah boundaries).
 */
import { getDataClient } from '@/core/data'
import type { NavIndex } from '@/core/data/types'
import type { AbsoluteVerseRef } from '@/core/quran/habitVerses'
import { buildPagePlaylist, buildVersePlaylist } from '@/core/audio/playlist'
import { pageReciter, verseReciter } from '@/core/audio/reciters'
import { useAudioEngine } from '@/composables/useAudioEngine'
import { useAudioStore } from '@/stores/audio'
import { reportAudioStartError } from '@/composables/audioPlaybackError'

export type TodaySource =
  | { kind: 'pages'; pages: number[] }
  | { kind: 'verses'; verses: AbsoluteVerseRef[] }

export function useTodayPlayer() {
  const store = useAudioStore()
  const engine = useAudioEngine()
  const data = getDataClient()
  let qpcNav: NavIndex | null = null
  let lastSource: TodaySource | null = null

  async function play(source: TodaySource, opts: { keepPlace?: boolean } = {}): Promise<void> {
    lastSource = source
    store.open = true
    store.loading = true
    try {
      if (source.kind === 'pages') {
        engine.setPlaylistAndPlay(buildPagePlaylist(source.pages, pageReciter(store.pageReciterId)), opts)
        return
      }
      await data.init()
      qpcNav ??= await data.getNavIndex('qpc')
      const nav = qpcNav
      const verses = source.verses.map((v) => ({
        surah: v.surah,
        ayah: v.ayah,
        page: nav.ayahToPage[`${v.surah}:${v.ayah}`] ?? 0,
        arabic: '',
      }))
      engine.setPlaylistAndPlay(
        buildVersePlaylist(verses, verseReciter(store.verseReciterId), {
          repeatCount: store.repeatCount,
          spaced: store.spaced,
        }),
        opts,
      )
    } catch (error) {
      // Caller (TodayAudioPlayer) fires this with `void player.play(...)` —
      // fire-and-forget. See `reportAudioStartError`'s doc comment for why
      // this catch exists at all (most commonly: offline, tapping Play
      // otherwise did nothing and looked like a crash).
      reportAudioStartError(error)
    } finally {
      store.loading = false
    }
  }

  /** Rebuild playback for the last source (a reciter or drill change), staying in place. */
  async function restart(): Promise<void> {
    if (lastSource) await play(lastSource, { keepPlace: true })
  }

  return { play, restart }
}
