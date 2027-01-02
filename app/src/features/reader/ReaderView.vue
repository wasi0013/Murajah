<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Headphones, Mic, Palette, Search, SlidersHorizontal } from 'lucide-vue-next'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { useAudioStore } from '@/stores/audio'
import { useRecorderStore } from '@/stores/recorder'
import { useReaderStore, READING_WIDTHS, type ReaderMode } from '@/stores/reader'
import type { Layout, NavIndex, WbwLang } from '@/core/data/types'
import { getDataClient } from '@/core/data'
import { resolveReaderTarget } from '@/core/navigation/readerRoute'
import { remapPage } from '@/core/navigation/remapPage'
import { useReaderRouteSync, type FriendlyResolution } from '@/composables/useReaderRouteSync'
import { useReaderPersistence } from '@/composables/useReaderPersistence'
import { useProgressPersistence } from '@/composables/useProgressPersistence'
import { useReadingReward } from '@/composables/useReadingReward'
import { useOutsideRevisionCredit } from '@/composables/useOutsideRevisionCredit'
import { lazyComponent, prefetchComponent } from '@/composables/lazyComponent'
import { useMadaniPage } from '@/composables/useMadaniPage'
import { getPageHasanah } from '@/core/memorization/pageHasanah.js'
import { useReaderKeyboard } from '@/composables/useReaderKeyboard'
import { useReaderLocation } from '@/composables/useReaderLocation'
import { useLayoutSwitch } from '@/composables/useLayoutSwitch'
import { useVerseStudy } from '@/composables/useVerseStudy'
import { useQuickJump } from '@/composables/useQuickJump'
import { useReadingTrail } from '@/composables/useReadingTrail'
import { usePagerIcons } from '@/composables/usePagerIcons'
import ReaderPager from './ReaderPager.vue'
import TafsirPanel from './TafsirPanel.vue'
import RecordCountdown from './RecordCountdown.vue'
import Slider from '@/components/Slider.vue'
import Icon from '@/components/Icon.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import Toggle from '@/components/Toggle.vue'
import Popover from '@/components/Popover.vue'
import TajweedLegend from '@/components/TajweedLegend.vue'
import BottomSheet from '@/components/BottomSheet.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import TrailBackChip from '@/components/TrailBackChip.vue'
import { useI18n } from '@/core/i18n'

const { t, dir } = useI18n()
const { prevIcon, nextIcon } = usePagerIcons(dir)

/**
 * Reader shell: a top bar (quick-jump + settings), the paged reading surface,
 * and an optional verse-study panel. The primary tab bar and "More" menu live
 * in the app shell (App.vue), not here. All view options live in a controls
 * bottom sheet; quick-jump resolves through the nav indexes. Reader state is
 * bound to the URL + persisted prefs.
 */
const reader = useReaderStore()
const router = useRouter()

const persistence = useReaderPersistence(reader)
const progressPersistence = useProgressPersistence()
// `nav` (per active layout) resolves friendly URLs (/:surah, /page/:page, /:slug).
const { juz, surahName, nav } = useReaderLocation(reader)

const FRIENDLY_ROUTES = new Set(['read-surah', 'read-ayah', 'read-page', 'read-slug'])
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// The QPC nav index, for `/page/N?scheme=qpc` links (Today, Progress, the journal):
// N is a canonical page, mapped into the active layout through the verse at its top.
// `false` once a load has failed, so such a link falls back to page N, not 'pending'.
const qpcNav = ref<NavIndex | false>()
const data = getDataClient()
data
  .init()
  .then(() => data.getNavIndex('qpc'))
  .then((n) => (qpcNav.value = n))
  .catch(() => (qpcNav.value = false))

/** Resolve the current URL as a friendly reader route (used both directions by the sync). */
function resolveFriendly(r: RouteLocationNormalizedLoaded): FriendlyResolution {
  if (!FRIENDLY_ROUTES.has(String(r.name))) return undefined
  if (!nav.value) return 'pending'
  const target = resolveReaderTarget(
    {
      surah: first(r.params.surah),
      ayah: first(r.params.ayah),
      page: first(r.params.page),
      slug: first(r.params.slug),
    },
    nav.value,
  )
  if (target && r.name === 'read-page' && r.query.scheme === 'qpc' && reader.layout !== 'qpc') {
    if (qpcNav.value === undefined) return 'pending'
    if (qpcNav.value) return { page: remapPage(qpcNav.value, nav.value, target.page) }
  }
  return target
}

const sync = useReaderRouteSync(reader, router, { resolveFriendly })
// Re-apply once nav finishes loading, so a friendly deep-link that was 'pending' resolves.
watch(nav, () => sync.applyRoute())
watch(qpcNav, () => {
  if (router.currentRoute.value.query.scheme === 'qpc') sync.applyRoute()
})
const { switchTo } = useLayoutSwitch(reader)
const study = useVerseStudy(reader)
const { jumpTo } = useQuickJump(reader)
useReaderKeyboard(reader, () => dir.value === 'rtl')

// Reading-time hasanah: accrue against the canonical Madani page (Indopak maps in).
const madaniPage = useMadaniPage(reader)
useReadingReward(madaniPage, getPageHasanah, useOutsideRevisionCredit().credit)

// Recitation audio — lazy, so its code stays out of the reader's initial bundle.
const audio = useAudioStore()
// onFail puts the headphone trigger back to its resting state — without it, a
// failed load (offline) left it looking pressed with nothing rendered (see
// lazyComponent's doc comment; the chunk can't be retried until the next
// visit). `playerFailed` does that locally. `audio.open` is a global flag
// Listen/Today's own (non-lazy) mini-player reads too, and closing it forgets
// the queue, so it's only cleared when nothing is queued: a session started
// there, playing or paused, must survive Reader's copy failing to load.
const playerFailed = ref(false)
const playerShown = computed(() => audio.open && !playerFailed.value)
const audioHostLoader = () => import('@/features/audio/AudioHost.vue')
const AudioHost = lazyComponent(audioHostLoader, () => {
  playerFailed.value = true
  if (!audio.current) audio.open = false
})
const audioPages = computed(() => [reader.page])
const audioNextPages = computed(() => (reader.page < reader.pageCount ? [reader.page + 1] : []))
// The recited ayah (verse grain), or a deep-linked ayah (/2/255) — highlighted +
// scrolled to in the tafsir surface.
const activeVerseKey = computed(() =>
  audio.activeVerse ? `${audio.activeVerse.surah}:${audio.activeVerse.ayah}` : reader.focusVerse,
)
// A non-audio jump (surah/juz/ayah deep-link) should always scroll, even if the
// user has turned off *audio* auto-scroll — that pref only governs following the
// reciter (mirrors ReaderPager.vue's `surfaceAutoScroll`).
const tafsirAutoScroll = computed(() => (audio.activeVerse ? audio.autoScroll : true))

// Record-your-recitation (7.6) — lazy panel, opened from the mic control. The
// reading surface blurs while `recorder.active`, so a recall test can't be read
// off the page while it's being recited into the mic.
const recordOpen = ref(false)
const recordAutoStart = ref(false)
const recordingPanelLoader = () => import('@/features/audio/RecordingPanel.vue')
const RecordingPanel = lazyComponent(recordingPanelLoader, () => (recordOpen.value = false))
const recorder = useRecorderStore()

// Warm both chunks during idle time so the first tap of either the headphone
// or mic icon doesn't pay their import waterfall live — see
// prefetchComponent's doc comment. AudioHost's graph is the deeper one (it
// pulls in the reciter picker, playlist builder, etc.), which is what made
// its delay noticeable next to the mic's much shallower one.
onMounted(() => {
  prefetchComponent(audioHostLoader)
  prefetchComponent(recordingPanelLoader)
})

// Today's quick-test habit sends a random memorized page here (recorder.pendingPage)
// and pushes the URL; once the reader actually lands on that page, run the
// countdown then open the panel pre-armed to start recording itself. The pending
// page is canonical, so it's matched against the Madani page, not the layout's own.
const quickTestCountdown = ref(false)
watch(
  madaniPage,
  (page) => {
    if (recorder.consumePending(page)) quickTestCountdown.value = true
  },
  { immediate: true },
)
function onQuickTestCountdownDone() {
  quickTestCountdown.value = false
  recordAutoStart.value = true
  recordOpen.value = true
}
function openRecordManually() {
  recordAutoStart.value = false
  recordOpen.value = true
}

const layoutOptions = computed(() => [
  { value: 'qpc', label: t('reader.uthmani') },
  { value: 'indopak', label: t('reader.indopak') },
])
// Word-by-word target languages carry their own endonyms, not UI copy — left literal.
const wbwLangOptions = [
  { value: 'en', label: 'EN' },
  { value: 'bn', label: 'বাংলা' },
]
const modeOptions = computed(() => [
  { value: 'read', label: t('reader.read') },
  { value: 'mark-mistake', label: t('reader.mark') },
])

const sheetOpen = ref(false)
const paletteOpen = ref(false)
const legendOpen = ref(false)

// ReaderPager's page/font loader must not start against `reader.page`'s bare
// store default (1) — see useReaderPages' `readyGate` doc comment. Resolved
// once the block below has restored the real page, whichever source wins.
let resolveReaderReady: () => void
const readerReady = new Promise<void>((resolve) => {
  resolveReaderReady = resolve
})
/** Mirrors `readerReady` for synchronous checks (the reading trail's gate). */
const readerSettled = ref(false)

// Reading trail: recent reading spots, so a hop can always be retraced — listed
// in the quick-jump palette, plus a "back" chip right after a hop. Waits until
// the saved page has been restored *and* the URL applied (a friendly deep link
// stays 'pending' until the nav index loads, with the store still on page 1).
const trail = useReadingTrail({
  scheme: () => reader.layout,
  page: () => reader.page,
  ready: () => readerSettled.value && sync.applied.value,
})
function goBackTo(page: number) {
  reader.setFocusVerse(null)
  reader.goToPage(page)
}

onMounted(async () => {
  void progressPersistence.hydrate() // load memorization/hasanah before rewards accrue
  try {
    // The bare reader home (`/`) reopens on the last-read page; every other reader
    // route names a location in the URL, so restore prefs but let the URL own the
    // page (otherwise the saved page clobbers a deep-link — /78 snapped to page 50).
    const urlNamesPage = String(router.currentRoute.value.name) !== 'home'
    await persistence.hydrate({ skipPage: urlNamesPage }) // saved prefs first…
    sync.applyRoute() // …then the URL wins for layout/page/toggles it specifies
  } finally {
    // Always resolve, even if the block above throws — ReaderPager's page
    // load is gated on this (see useReaderPages' `readyGate` doc comment),
    // and leaving it unresolved would strand the reader on its skeleton
    // forever, which is a worse failure than loading the wrong page once.
    // (getPref/setPref already swallow their own errors, so this is
    // defense-in-depth rather than a known reachable path today.)
    resolveReaderReady()
    readerSettled.value = true
  }
})
onBeforeUnmount(() => {
  sync.dispose()
  persistence.dispose()
  progressPersistence.dispose()
})

const maxStep = READING_WIDTHS.length - 1
const canPrev = computed(() => reader.page > 1)
const canNext = computed(() => reader.page < reader.pageCount)

// A page turn (next/prev — see reader.nextPage/prevPage) should land the reader
// back at the top, since a page can be taller than the viewport and the next
// page's own top is what's relevant, not wherever the previous page happened to
// be scrolled to. `.app-content` (App.vue) is the actual scroll container, not
// this component, so we reach for it directly. Skipped when a verse deep-link
// is driving the page (reader.focusVerse) — that already scrolls itself to the
// verse, and resetting to top first would just fight it.
const rootEl = ref<HTMLElement>()
watch(
  () => reader.page,
  (_page, prevPage) => {
    if (prevPage === undefined) return // initial load — nothing to reset yet
    if (reader.focusVerse) return
    rootEl.value?.closest<HTMLElement>('.app-content')?.scrollTo({ top: 0 })
  },
)
</script>

<template>
  <main ref="rootEl" class="reader">
    <header class="topbar">
      <button
        class="icon-btn"
        :disabled="!canPrev"
        :aria-label="t('reader.prevPage')"
        @click="reader.prevPage()"
      >
        <Icon :icon="prevIcon" :size="22" />
      </button>

      <button class="jump" :aria-label="t('reader.jump')" @click="paletteOpen = true">
        <Icon :icon="Search" :size="16" />
        <span class="indicator">
          <span class="page-n">{{ t('common.page', { n: reader.page }) }} / {{ reader.pageCount }}</span>
          <span v-if="juz || surahName" class="page-meta">
            <template v-if="juz">{{ t('common.juz', { n: juz }) }}</template>
            <template v-if="juz && surahName"> · </template>
            <bdi v-if="surahName" lang="ar">{{ surahName }}</bdi>
          </span>
        </span>
      </button>

      <button
        class="icon-btn"
        :disabled="!canNext"
        :aria-label="t('reader.nextPage')"
        @click="reader.nextPage()"
      >
        <Icon :icon="nextIcon" :size="22" />
      </button>

      <button
        class="icon-btn"
        :aria-pressed="playerShown"
        :aria-label="t('reader.audio')"
        @click="audio.open = true"
      >
        <Icon :icon="Headphones" :size="20" />
      </button>

      <button
        class="icon-btn"
        :aria-pressed="recordOpen"
        :aria-label="t('reader.record')"
        @click="openRecordManually"
      >
        <Icon :icon="Mic" :size="20" />
      </button>

      <button class="icon-btn" :aria-label="t('reader.settings')" @click="sheetOpen = true">
        <Icon :icon="SlidersHorizontal" :size="20" />
      </button>
      <TrailBackChip :page="trail.backTo.value" @back="goBackTo" @dismiss="trail.dismissBack()" />
    </header>

    <!-- Tafsir & translations replaces the mushaf as the reading surface; turning
         it off brings the normal layout (and its options) back. -->
    <ReaderPager
      v-if="!reader.tafsir"
      class="reader-surface"
      :class="{ blurred: recorder.active }"
      :ready-gate="readerReady"
      :revision-page="madaniPage"
    />

    <TafsirPanel
      v-else
      class="reader-surface"
      :class="{ blurred: recorder.active }"
      :entries="study.entries.value"
      :font-family="study.fontFamily.value"
      :tafsir="study.tafsir.value"
      :loading="study.loading.value"
      :active-verse="activeVerseKey"
      :auto-scroll="tafsirAutoScroll"
      :revision-page="madaniPage"
      @expand="study.expandTafsir($event)"
    />

    <CommandPalette
      v-model:open="paletteOpen"
      :recent="paletteOpen ? trail.recentPages() : []"
      @select="jumpTo($event)"
    />

    <AudioHost
      v-if="playerShown"
      view="text"
      :layout="reader.layout"
      :pages="audioPages"
      :next-pages="audioNextPages"
      @need-next-page="reader.nextPage()"
    />

    <RecordingPanel
      v-if="recordOpen"
      v-model:open="recordOpen"
      :page="reader.page"
      :auto-start="recordAutoStart"
    />

    <RecordCountdown v-if="quickTestCountdown" :seconds="5" @done="onQuickTestCountdownDone" />

    <BottomSheet v-model:open="sheetOpen" :label="t('reader.settings')">
      <div class="settings">
        <h2 class="settings-title">{{ t('reader.settings') }}</h2>

        <div class="row">
          <span class="row-label">{{ t('reader.script') }}</span>
          <SegmentedControl
            :model-value="reader.layout"
            :options="layoutOptions"
            :label="t('reader.script')"
            @update:model-value="switchTo($event as Layout)"
          />
        </div>

        <div v-if="!reader.tafsir" class="row">
          <label class="row-label" for="size-slider">{{ t('reader.width') }}</label>
          <Slider
            id="size-slider"
            :model-value="reader.textSizeStep"
            :min="0"
            :max="maxStep"
            :step="1"
            :label="t('reader.width')"
            @update:model-value="reader.setTextSizeStep($event)"
          />
        </div>

        <div v-if="!reader.tafsir && reader.layout === 'qpc'" class="row">
          <span class="row-label">{{ t('reader.tajweed') }}</span>
          <div class="row-end">
            <Popover v-if="reader.tajweedActive" v-model:open="legendOpen" :label="t('reader.tajweedLegend')">
              <template #trigger>
                <button type="button" class="legend-btn" :aria-label="t('reader.tajweedLegend')">
                  <Icon :icon="Palette" :size="16" />
                </button>
              </template>
              <TajweedLegend />
            </Popover>
            <Toggle
              :model-value="reader.tajweed"
              :label="t('reader.tajweed')"
              @update:model-value="reader.toggleTajweed()"
            />
          </div>
        </div>

        <div v-if="!reader.tafsir" class="row">
          <span class="row-label">{{ t('reader.wbw') }}</span>
          <div class="row-end">
            <SegmentedControl
              v-if="reader.wbw"
              :model-value="reader.wbwLang"
              :options="wbwLangOptions"
              :label="t('reader.wbwLang')"
              @update:model-value="reader.setWbwLang($event as WbwLang)"
            />
            <Toggle
              :model-value="reader.wbw"
              :label="t('reader.wbwToggle')"
              @update:model-value="reader.toggleWbw()"
            />
          </div>
        </div>

        <div class="row">
          <span class="row-label">{{ t('reader.tafsir') }}</span>
          <Toggle
            :model-value="reader.tafsir"
            :label="t('reader.tafsirToggle')"
            @update:model-value="reader.toggleTafsir()"
          />
        </div>

        <div v-if="!reader.tafsir" class="row">
          <span class="row-label">{{ t('reader.tapMode') }}</span>
          <SegmentedControl
            :model-value="reader.mode"
            :options="modeOptions"
            :label="t('reader.tapMode')"
            @update:model-value="reader.setMode($event as ReaderMode)"
          />
        </div>
      </div>
    </BottomSheet>
  </main>
</template>

<style scoped>
.reader {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  background: var(--color-bg);
}
.reader-surface {
  flex: 1 0 auto;
  filter: blur(0);
  transition: filter var(--duration-base) var(--ease-emphasized);
}
.reader-surface.blurred {
  filter: blur(10px);
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .reader-surface {
    transition: none;
  }
}
.topbar {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem calc(0.5rem);
  padding-top: calc(0.5rem + env(safe-area-inset-top));
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 2.25rem;
  width: 2.25rem;
  flex: 0 0 auto;
  border-radius: var(--radius-md);
  color: var(--color-text);
}
.icon-btn:hover:not(:disabled) {
  background: var(--color-elevated);
}
.icon-btn:disabled {
  opacity: 0.4;
}
.icon-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.jump {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex: 1;
  min-width: 0;
  height: 2.25rem;
  padding: 0 0.75rem;
  border-radius: var(--radius-md);
  background: var(--color-elevated);
  color: var(--color-text-muted);
}
.jump:hover {
  color: var(--color-text);
}
.jump:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.indicator {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
  text-align: start;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  /* `.page-meta` (juz/surah name) only renders once useReaderLocation's nav
     index has loaded — reserve its line up front (measured: a real,
     confirmed layout shift via the Layout Instability API) rather than
     growing the topbar the moment it arrives, same technique as the WBW
     gloss's reserved line in ReadingSurface.vue. */
  min-height: calc((var(--text-sm) + var(--text-xs)) * 1.15);
}
.page-n {
  font-size: var(--text-sm);
  color: var(--color-text);
  white-space: nowrap;
}
.page-meta {
  font-size: var(--text-xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.settings {
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  padding-bottom: 0.5rem;
}
.settings-title {
  font-size: var(--text-base);
  font-weight: 600;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}
.row-label {
  font-size: var(--text-sm);
  color: var(--color-text);
}
.row-end {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.legend-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 2rem;
  width: 2rem;
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
}
.legend-btn:hover {
  background: var(--color-elevated);
  color: var(--color-text);
}
.legend-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
/* The page-width slider shouldn't stretch full-width in the row. */
.row :deep(.murajah-slider) {
  width: 12rem;
}
</style>
