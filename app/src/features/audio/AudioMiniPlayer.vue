<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  AudioLines,
  ChevronDown,
  ChevronUp,
  Headphones,
  Loader2,
  Minimize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-vue-next'
import Icon from '@/components/Icon.vue'
import AudioControlsTray from './AudioControlsTray.vue'
import { useAudioEngine } from '@/composables/useAudioEngine'
import { useAudioStore } from '@/stores/audio'
import { PAGE_MODE_UNAVAILABLE_HINT } from '@/core/audio/pageMode'
import { useI18n } from '@/core/i18n'

/**
 * The mini-player (7.2.1) — the always-simple surface: transport, a slim seekable
 * progress bar, the grain toggle, and the reciter name. Advanced controls live in
 * the expandable tray below. Docks above the bottom nav, thumb-zone actions, safe-
 * area aware. Reads playback state from the store; drives the engine directly.
 *
 * Can be minimized to a floating button (bottom end corner) that keeps playback
 * going: tapping it brings the dock back, and its small close button quits audio.
 */
const props = withDefaults(
  defineProps<{
    pageAvailable: boolean
    /** The grain that will actually play (page degrades to verse where unavailable). */
    effectiveGrain: 'verse' | 'page'
    reciterName: string
    /** The reader shows a verse/page grain toggle; Listen (page-only) hides it. */
    showGrain?: boolean
    /**
     * Whether the advanced tray's repeat-count/spaced-drill section applies here.
     * Only reader/mushaf verse grain and Today's verses-of-day tab actually wire
     * these into playback; everywhere else (any page grain; Listen, a
     * straight-through whole-scope playthrough rather than a per-verse drill)
     * leaves it false so the control is never shown implying an effect it
     * doesn't have.
     */
    showRepeat?: boolean
  }>(),
  { showGrain: true, showRepeat: true },
)
const emit = defineEmits<{ start: []; rebuild: []; openPicker: []; close: [] }>()

const store = useAudioStore()
const engine = useAudioEngine()
const { t } = useI18n()

const trayOpen = ref(false)

const empty = computed(() => store.playlist.length === 0)
const progressPct = computed(() => `${(store.progress * 100).toFixed(2)}%`)
const regionStyle = computed(() => {
  const r = store.region
  if (!r || store.duration <= 0) return null
  return {
    left: `${(r.start / store.duration) * 100}%`,
    width: `${((r.end - r.start) / store.duration) * 100}%`,
  }
})

const nowLabel = computed(() => {
  const c = store.current
  if (!c) return t('audio.readyToPlay')
  return c.kind === 'verse' && c.verse
    ? t('audio.ayahLabel', { surah: c.verse.surah, ayah: c.verse.ayah })
    : c.label
})

function onPlay() {
  if (empty.value) emit('start')
  else engine.toggle()
}

function setGrain(grain: 'verse' | 'page') {
  if (grain === 'page' && !props.pageAvailable) return
  // Compare against what's actually loaded (`effectiveGrain`), not the stored
  // preference — a re-tap of the button matching reality is still a no-op, but a
  // tap on the other button always rebuilds, even if `store.grain` already agreed
  // with it (e.g. audio playing here started from a sibling view).
  if (props.effectiveGrain === grain) return
  store.grain = grain
  emit('rebuild')
}

function seek(e: MouseEvent) {
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  engine.seekToFraction((e.clientX - rect.left) / rect.width)
}

function fmt(s: number) {
  if (!Number.isFinite(s) || s < 0) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

// The floating button's progress ring: circumference of the r=26 circle below.
const RING = 2 * Math.PI * 26
const ringOffset = computed(() => RING * (1 - Math.min(1, Math.max(0, store.progress))))

// Publish the player's actual rendered height as a CSS custom property so any
// view can reserve exactly enough space to keep its content clear of this
// fixed-position dock — e.g. the mushaf's page image (MushafView.vue), which
// would otherwise size itself against the raw viewport and let this cover its
// bottom. Written to `documentElement` (not a local ref) since the dock
// itself is fixed/global, not scoped to whichever view happens to render it.
// Tracks the tray expanding/collapsing and safe-area changes for free; reset
// on unmount so a closed player never leaves stale reserved space behind.
//
// Minimized, the dock is gone (`0px`) and `--audio-fab-space` takes over: the
// room App.vue leaves under the content so the floating button never covers
// the last line once scrolled to the bottom (button + its gap + breathing room).
const FAB_SPACE = '5.5rem'
const rootEl = ref<HTMLElement>()
const docStyle = () => document.documentElement.style
let ro: ResizeObserver | undefined
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  ro = new ResizeObserver(([entry]) => {
    const h = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect.height
    // Rounded up: the height is fractional, and reserving it exactly could
    // leave the content's last 1/64px under the player after layout rounding.
    if (h && !store.minimized) docStyle().setProperty('--audio-player-h', `${Math.ceil(h)}px`)
  })
  if (rootEl.value) ro.observe(rootEl.value)
})
// The dock unmounts while minimized, so observe it again each time it comes back.
watch(rootEl, (el, old) => {
  if (old) ro?.unobserve(old)
  if (el) ro?.observe(el)
})
watch(
  () => store.minimized,
  (minimized) => {
    if (minimized) {
      docStyle().setProperty('--audio-player-h', '0px')
      docStyle().setProperty('--audio-fab-space', FAB_SPACE)
    } else {
      docStyle().removeProperty('--audio-fab-space')
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  ro?.disconnect()
  docStyle().removeProperty('--audio-player-h')
  docStyle().removeProperty('--audio-fab-space')
})
</script>

<template>
  <div v-if="store.minimized" class="fab" role="region" :aria-label="t('audio.player')">
    <button
      type="button"
      class="fab-main"
      :class="{ playing: store.isPlaying }"
      :aria-label="t('audio.expand')"
      :title="nowLabel"
      @click="store.minimized = false"
    >
      <svg class="fab-ring" viewBox="0 0 60 60" aria-hidden="true">
        <circle class="fab-ring-track" cx="30" cy="30" r="26" />
        <circle
          class="fab-ring-fill"
          cx="30"
          cy="30"
          r="26"
          :stroke-dasharray="RING"
          :stroke-dashoffset="ringOffset"
        />
      </svg>
      <Icon v-if="store.loading" :icon="Loader2" :size="22" class="spin" />
      <Icon v-else :icon="store.isPlaying ? AudioLines : Headphones" :size="22" />
    </button>
    <button type="button" class="fab-close" :aria-label="t('audio.close')" @click="emit('close')">
      <Icon :icon="X" :size="14" />
    </button>
  </div>

  <section v-else ref="rootEl" class="player" :class="{ expanded: trayOpen }" :aria-label="t('audio.player')">
    <div class="top">
      <div class="meta">
        <span class="now">{{ nowLabel }}</span>
        <button type="button" class="reciter" @click="emit('openPicker')">
          {{ reciterName }}
        </button>
      </div>

      <div v-if="showGrain" class="grain" role="radiogroup" :aria-label="t('audio.grainAria')">
        <button
          type="button"
          role="radio"
          class="grain-btn"
          :class="{ on: effectiveGrain === 'verse' }"
          :aria-checked="effectiveGrain === 'verse'"
          @click="setGrain('verse')"
        >
          {{ t('audio.grainVerse') }}
        </button>
        <button
          type="button"
          role="radio"
          class="grain-btn"
          :class="{ on: effectiveGrain === 'page' }"
          :aria-checked="effectiveGrain === 'page'"
          :disabled="!pageAvailable"
          :title="pageAvailable ? undefined : PAGE_MODE_UNAVAILABLE_HINT"
          @click="setGrain('page')"
        >
          {{ t('audio.grainPage') }}
        </button>
      </div>

      <button
        type="button"
        class="icon-btn minimize"
        :aria-label="t('audio.minimize')"
        @click="store.minimized = true"
      >
        <Icon :icon="Minimize2" :size="18" />
      </button>
      <button type="button" class="icon-btn close" :aria-label="t('audio.close')" @click="emit('close')">
        <Icon :icon="X" :size="18" />
      </button>
    </div>

    <button
      type="button"
      class="bar"
      :aria-label="t('audio.seek')"
      @click="seek"
    >
      <span class="bar-track">
        <span class="bar-fill" :style="{ width: progressPct }" />
        <span v-if="regionStyle" class="bar-region" :style="regionStyle" />
      </span>
    </button>
    <div class="times">
      <span>{{ fmt(store.currentTime) }}</span>
      <span>{{ fmt(store.duration) }}</span>
    </div>

    <div class="controls">
      <button
        type="button"
        class="icon-btn"
        :aria-label="t('audio.previous')"
        :disabled="!store.hasPrev"
        @click="engine.prev()"
      >
        <Icon :icon="SkipBack" :size="22" />
      </button>

      <button
        type="button"
        class="play"
        :aria-label="store.isPlaying ? t('audio.pause') : t('audio.play')"
        @click="onPlay"
      >
        <Icon v-if="store.loading" :icon="Loader2" :size="26" class="spin" />
        <Icon v-else :icon="store.isPlaying ? Pause : Play" :size="26" />
      </button>

      <button
        type="button"
        class="icon-btn"
        :aria-label="t('audio.next')"
        :disabled="!store.hasNext"
        @click="engine.next()"
      >
        <Icon :icon="SkipForward" :size="22" />
      </button>

      <button
        type="button"
        class="icon-btn more"
        :aria-expanded="trayOpen"
        :aria-label="t('audio.moreControls')"
        @click="trayOpen = !trayOpen"
      >
        <Icon :icon="trayOpen ? ChevronDown : ChevronUp" :size="20" />
      </button>
    </div>

    <AudioControlsTray v-if="trayOpen" :show-repeat="props.showRepeat" @rebuild="emit('rebuild')" />
  </section>
</template>

<style scoped>
.player {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  /* Above the sticky bottom tab bar (--z-sticky) so its controls are clickable;
     below sheets (--z-sheet) so the reciter picker / dialogs overlay it. */
  z-index: var(--z-dropdown);
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.6rem 0.9rem calc(0.6rem + env(safe-area-inset-bottom));
  background: var(--color-elevated);
  border-top: 1px solid var(--color-border);
  box-shadow: 0 -8px 24px -12px rgb(0 0 0 / 0.28);
}
.top {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.now {
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--color-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.reciter {
  font-size: var(--text-xs);
  color: var(--color-accent);
  font-weight: 600;
  text-align: start;
  cursor: pointer;
}
.grain {
  display: inline-flex;
  gap: 0.2rem;
  padding: 0.2rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-full);
  background: var(--color-surface);
}
.grain-btn {
  min-height: 1.9rem;
  padding: 0 0.7rem;
  border-radius: var(--radius-full);
  font-size: var(--text-xs);
  font-weight: 700;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: background var(--duration-fast), color var(--duration-fast);
}
.grain-btn.on {
  background: var(--color-accent);
  color: var(--color-accent-contrast);
}
.grain-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.bar {
  padding: 0.4rem 0;
  cursor: pointer;
}
.bar-track {
  position: relative;
  display: block;
  height: 5px;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-text) 14%, transparent);
  overflow: hidden;
}
.bar-fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--color-accent);
  border-radius: var(--radius-full);
}
.bar-region {
  position: absolute;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--color-warn) 55%, transparent);
}
.times {
  display: flex;
  justify-content: space-between;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  margin-top: -0.2rem;
}
.controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2.75rem;
  height: 2.75rem;
  border-radius: var(--radius-full);
  color: var(--color-text);
  cursor: pointer;
  transition: background var(--duration-fast);
}
.icon-btn:hover {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
}
.icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.close,
.minimize {
  width: 2.25rem;
  height: 2.25rem;
  color: var(--color-text-muted);
}
.more {
  margin-inline-start: 0.5rem;
}
.play {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 3.4rem;
  height: 3.4rem;
  border-radius: var(--radius-full);
  background: var(--color-accent);
  color: var(--color-accent-contrast);
  cursor: pointer;
  transition: transform var(--duration-fast);
}
.play:active {
  transform: scale(0.94);
}
.fab {
  position: fixed;
  /* Above the mobile tab bar (its measured height, published by App.vue);
     the desktop rail is beside the content, so there it's the viewport edge. */
  bottom: calc(var(--shell-tabbar-h, 0px) + 1rem);
  inset-inline-end: 1rem;
  z-index: var(--z-dropdown);
}
@media (min-width: 1024px) {
  .fab {
    bottom: calc(1.25rem + env(safe-area-inset-bottom));
    inset-inline-end: 1.25rem;
  }
}
.fab-main {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 3.5rem;
  height: 3.5rem;
  border-radius: var(--radius-full);
  background: var(--color-accent);
  color: var(--color-accent-contrast);
  box-shadow: 0 6px 20px -6px rgb(0 0 0 / 0.4);
  cursor: pointer;
  transition: transform var(--duration-fast);
}
.fab-main:active {
  transform: scale(0.94);
}
.fab-main:focus-visible,
.fab-close:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 3px;
}
.fab-ring {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  /* Start the ring at 12 o'clock. */
  transform: rotate(-90deg);
}
.fab-ring circle {
  fill: none;
  stroke-width: 3;
}
.fab-ring-track {
  stroke: color-mix(in srgb, var(--color-accent-contrast) 25%, transparent);
}
.fab-ring-fill {
  stroke: var(--color-accent-contrast);
  stroke-linecap: round;
  transition: stroke-dashoffset 0.25s linear;
}
.fab-close {
  position: absolute;
  top: -0.35rem;
  inset-inline-start: -0.35rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: var(--radius-full);
  background: var(--color-elevated);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 6px rgb(0 0 0 / 0.2);
  cursor: pointer;
}
/* A bigger touch target than the badge itself. */
.fab-close::before {
  content: '';
  position: absolute;
  inset: -0.6rem;
}
.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation-duration: 2s;
  }
  .play:active,
  .fab-main:active {
    transform: none;
  }
  .fab-ring-fill {
    transition: none;
  }
}
</style>
