<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  ArchiveRestore,
  ArrowLeft,
  Download,
  MessageCircle,
  RotateCcw,
  Smartphone,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-vue-next'
import { useSettingsStore, type ThemeName } from '@/stores/settings'
import { useI18n } from '@/core/i18n'
import { LOCALE_LIST, LOCALES, type Locale } from '@/core/i18n/types'
import { exportUserData, importUserData, type ExportSnapshot } from '@/core/storage/exportImport'
import { downloadBackup, readBackupFile } from '@/core/storage/backupFile'
import { resetApp, clearResourceCache } from '@/core/storage/resetApp'
import { hasLegacyData, recoverLegacyData } from '@/core/storage/legacyRecovery'
import { toast } from '@/composables/useToast'
import { useInstallPrompt } from '@/composables/useInstallPrompt'
import { DISCORD_URL } from '@/core/links'
import Icon from '@/components/Icon.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import Toggle from '@/components/Toggle.vue'
import Button from '@/components/Button.vue'
import Modal from '@/components/Dialog.vue'

/**
 * The app's settings surface, reached from the reader's "More" sheet. It owns
 * the preferences with no in-context home — the colour theme and app language —
 * and hosts data backup: a lossless JSON export and an import that replaces the
 * data it carries (after a confirm), then reloads so every view rehydrates.
 */
const router = useRouter()
const settings = useSettingsStore()
const { t, locale, setLocale } = useI18n()
const { canInstall, isIOSManualInstall, promptInstall } = useInstallPrompt()

const themeOptions = computed<{ value: ThemeName; label: string }[]>(() => [
  { value: 'light', label: t('settings.appearance.light') },
  { value: 'dark', label: t('settings.appearance.dark') },
  { value: 'sepia', label: t('settings.appearance.sepia') },
])

// SegmentedControl is a two-way string model; funnel writes through setTheme so
// the choice is applied to the document and persisted, not just held in the ref.
const theme = computed<string>({
  get: () => settings.theme,
  set: (v) => settings.setTheme(v as ThemeName),
})

// Each language names itself (endonym) in the picker, regardless of active UI
// language. Switching is async (the catalog lazy-loads) but the setter is sync.
const languageOptions = LOCALE_LIST.map((l) => ({ value: l, label: LOCALES[l].native }))
const language = computed<string>({
  get: () => locale.value,
  set: (v) => void setLocale(v as Locale),
})

// Progress-tracking toggles: same computed({get,set}) bridge as theme/language
// above, funnelling writes through the store's setters so each is persisted,
// not just held in a local ref. Turning one off stops that metric's accrual
// entirely (stores/progress.ts) and hides its Progress-view card
// (StatsSummary.vue) — see the hint copy below.
const trackHasanah = computed<boolean>({
  get: () => settings.trackHasanah,
  set: (v) => settings.setTrackHasanah(v),
})
const trackReadingTime = computed<boolean>({
  get: () => settings.trackReadingTime,
  set: (v) => settings.setTrackReadingTime(v),
})
const trackListeningTime = computed<boolean>({
  get: () => settings.trackListeningTime,
  set: (v) => settings.setTrackListeningTime(v),
})

// —— Data backup ————————————————————————————————————
const fileInput = ref<HTMLInputElement>()
const pending = ref<ExportSnapshot | null>(null)
const confirmOpen = ref(false)
const importing = ref(false)

async function exportData() {
  try {
    downloadBackup(await exportUserData())
    toast(t('settings.data.exported'), { variant: 'success' })
  } catch {
    toast(t('settings.data.exportFailed'), { variant: 'error' })
  }
}

function pickFile() {
  fileInput.value?.click()
}

// A picked file is validated up front; only a good backup opens the confirm, so
// the destructive step is never reached for junk input.
async function onFileChosen(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // allow re-picking the same file
  if (!file) return
  try {
    pending.value = await readBackupFile(file)
    confirmOpen.value = true
  } catch (err) {
    toast(err instanceof Error ? err.message : t('settings.data.notBackup'), {
      variant: 'error',
    })
  }
}

async function confirmImport() {
  const snap = pending.value
  if (!snap) return
  importing.value = true
  try {
    await importUserData(snap)
    confirmOpen.value = false
    pending.value = null
    toast(t('settings.data.restored'), { variant: 'success' })
    // Reload so every store rehydrates from the imported data (this view holds none).
    // The import keeps every other write blocked until then, so the toast can show.
    setTimeout(() => window.location.reload(), 600)
  } catch {
    importing.value = false
    toast(t('settings.data.restoreFailed'), { variant: 'error' })
  }
}

function cancelImport() {
  confirmOpen.value = false
  pending.value = null
}

// —— Recover legacy data (only offered while it's actually there) ————
const hasLegacy = ref(false)
onMounted(() => {
  void hasLegacyData().then((v) => (hasLegacy.value = v))
})

const recoverConfirmOpen = ref(false)
const recovering = ref(false)

async function confirmRecover() {
  recovering.value = true
  const result = await recoverLegacyData()
  recoverConfirmOpen.value = false
  recovering.value = false

  if (result.status === 'recovered') {
    hasLegacy.value = false
    toast(t('settings.dangerZone.recover.done'), { variant: 'success' })
    setTimeout(() => window.location.reload(), 600)
  } else if (result.status === 'delete-blocked') {
    // Merged and backed up — only the old copy's deletion failed (another tab
    // still has it open). Reload to pick up the merge; the option stays
    // visible next visit (murajah-db is still there) so it can be retried.
    toast(t('settings.dangerZone.recover.blocked'), { variant: 'error' })
    setTimeout(() => window.location.reload(), 600)
  } else if (result.status === 'no-data') {
    hasLegacy.value = false
    toast(t('settings.dangerZone.recover.noData'), { variant: 'error' })
  } else {
    toast(t('settings.dangerZone.recover.failed'), { variant: 'error' })
  }
}

function cancelRecover() {
  recoverConfirmOpen.value = false
}

// —— Full reset ————————————————————————————————————
const resetConfirmOpen = ref(false)
const resetting = ref(false)

async function confirmReset() {
  resetting.value = true
  try {
    await resetApp()
    resetConfirmOpen.value = false
    toast(t('settings.dangerZone.reset.done'), { variant: 'success' })
    // Hard navigation (not router.push): every store, the SW registration, and
    // all caches must reinitialize from scratch, exactly like a first visit.
    setTimeout(() => {
      window.location.href = '/'
    }, 600)
  } catch {
    resetting.value = false
    toast(t('settings.dangerZone.reset.failed'), { variant: 'error' })
  }
}

function cancelReset() {
  resetConfirmOpen.value = false
}

// —— Clear cache (safe — never touches memorization data) —————————
const clearCacheConfirmOpen = ref(false)
const clearingCache = ref(false)

async function confirmClearCache() {
  clearingCache.value = true
  try {
    await clearResourceCache()
    clearCacheConfirmOpen.value = false
    toast(t('settings.dangerZone.clearCache.cleared'), { variant: 'success' })
    // Reload so every in-memory cache (the data worker's dedupe map, loaded
    // font faces) starts clean against the now-empty persistent caches.
    setTimeout(() => window.location.reload(), 600)
  } catch {
    clearingCache.value = false
    toast(t('settings.dangerZone.clearCache.clearFailed'), { variant: 'error' })
  }
}

function cancelClearCache() {
  clearCacheConfirmOpen.value = false
}
</script>

<template>
  <main class="settings-view">
    <header class="topbar">
      <button
        class="icon-btn"
        type="button"
        :aria-label="t('common.backToReader')"
        @click="router.push('/')"
      >
        <Icon :icon="ArrowLeft" :size="20" />
      </button>
      <h1 class="title">{{ t('settings.title') }}</h1>
    </header>

    <section v-if="canInstall || isIOSManualInstall" class="section" :aria-label="t('pwa.installTitle')">
      <h2 class="section-title">{{ t('pwa.installTitle') }}</h2>
      <p class="lead">{{ t('pwa.installBody') }}</p>
      <Button v-if="canInstall" variant="secondary" @click="promptInstall">
        <Icon :icon="Smartphone" :size="18" />
        {{ t('pwa.install') }}
      </Button>
      <p v-else class="hint">{{ t('pwa.iosInstallHint') }}</p>
    </section>

    <section class="section" :aria-label="t('settings.appearance.title')">
      <h2 class="section-title">{{ t('settings.appearance.title') }}</h2>
      <div class="row">
        <span class="row-label">{{ t('settings.appearance.theme') }}</span>
        <SegmentedControl
          v-model="theme"
          :options="themeOptions"
          :label="t('settings.appearance.themeLabel')"
        />
      </div>
      <p class="hint">{{ t('settings.appearance.hint') }}</p>
    </section>

    <section class="section" :aria-label="t('settings.language.title')">
      <h2 class="section-title">{{ t('settings.language.title') }}</h2>
      <div class="row">
        <span class="row-label">{{ t('settings.language.label') }}</span>
        <SegmentedControl
          v-model="language"
          :options="languageOptions"
          :label="t('settings.language.label')"
        />
      </div>
      <p class="hint">{{ t('settings.language.hint') }}</p>
    </section>

    <section class="section" :aria-label="t('settings.tracking.title')">
      <h2 class="section-title">{{ t('settings.tracking.title') }}</h2>
      <div class="row">
        <span class="row-label">{{ t('settings.tracking.hasanah') }}</span>
        <Toggle v-model="trackHasanah" :label="t('settings.tracking.hasanah')" />
      </div>
      <div class="row">
        <span class="row-label">{{ t('settings.tracking.readingTime') }}</span>
        <Toggle v-model="trackReadingTime" :label="t('settings.tracking.readingTime')" />
      </div>
      <div class="row">
        <span class="row-label">{{ t('settings.tracking.listeningTime') }}</span>
        <Toggle v-model="trackListeningTime" :label="t('settings.tracking.listeningTime')" />
      </div>
      <p class="hint">{{ t('settings.tracking.hint') }}</p>
    </section>

    <section class="section" :aria-label="t('settings.data.title')">
      <h2 class="section-title">{{ t('settings.data.title') }}</h2>
      <p class="lead">{{ t('settings.data.lead') }}</p>
      <div class="actions">
        <Button variant="secondary" @click="exportData">
          <Icon :icon="Download" :size="18" />
          {{ t('settings.data.export') }}
        </Button>
        <Button variant="secondary" @click="pickFile">
          <Icon :icon="Upload" :size="18" />
          {{ t('settings.data.import') }}
        </Button>
      </div>
      <input
        ref="fileInput"
        class="sr-only"
        type="file"
        accept="application/json,.json"
        aria-hidden="true"
        tabindex="-1"
        @change="onFileChosen"
      />
    </section>

    <section class="section section-danger" :aria-label="t('settings.dangerZone.title')">
      <h2 class="section-title danger-title">
        <Icon :icon="TriangleAlert" :size="18" />
        {{ t('settings.dangerZone.title') }}
      </h2>
      <p class="lead">{{ t('settings.dangerZone.intro') }}</p>

      <div v-if="hasLegacy" class="danger-item">
        <p class="lead">{{ t('settings.dangerZone.recover.lead') }}</p>
        <div class="actions">
          <Button variant="secondary" @click="recoverConfirmOpen = true">
            <Icon :icon="ArchiveRestore" :size="18" />
            {{ t('settings.dangerZone.recover.action') }}
          </Button>
        </div>
      </div>

      <div class="danger-item">
        <p class="lead">{{ t('settings.dangerZone.clearCache.lead') }}</p>
        <div class="actions">
          <Button variant="warn" @click="clearCacheConfirmOpen = true">
            <Icon :icon="Trash2" :size="18" />
            {{ t('settings.dangerZone.clearCache.action') }}
          </Button>
        </div>
      </div>

      <div class="danger-item">
        <p class="lead">{{ t('settings.dangerZone.reset.warning') }}</p>
        <p class="hint">{{ t('settings.dangerZone.reset.backupHint') }}</p>
        <div class="actions">
          <Button variant="danger" @click="resetConfirmOpen = true">
            <Icon :icon="RotateCcw" :size="18" />
            {{ t('settings.dangerZone.reset.action') }}
          </Button>
        </div>
      </div>

      <div class="danger-item">
        <p class="lead">{{ t('settings.dangerZone.community.lead') }}</p>
        <div class="actions">
          <a
            class="discord-link"
            :href="DISCORD_URL"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon :icon="MessageCircle" :size="18" />
            {{ t('common.discord') }}
          </a>
        </div>
      </div>
    </section>

    <Modal v-model:open="confirmOpen" :label="t('settings.data.import')">
      <h3 class="modal-title">{{ t('settings.data.confirmTitle') }}</h3>
      <p class="modal-body">{{ t('settings.data.confirmBody') }}</p>
      <div class="modal-actions">
        <Button variant="ghost" :disabled="importing" @click="cancelImport">
          {{ t('common.cancel') }}
        </Button>
        <Button variant="danger" :loading="importing" @click="confirmImport">
          {{ t('settings.data.replace') }}
        </Button>
      </div>
    </Modal>

    <Modal v-model:open="recoverConfirmOpen" :label="t('settings.dangerZone.recover.action')">
      <h3 class="modal-title">{{ t('settings.dangerZone.recover.confirmTitle') }}</h3>
      <p class="modal-body">{{ t('settings.dangerZone.recover.confirmBody') }}</p>
      <div class="modal-actions">
        <Button variant="ghost" :disabled="recovering" @click="cancelRecover">
          {{ t('common.cancel') }}
        </Button>
        <Button variant="secondary" :loading="recovering" @click="confirmRecover">
          {{ t('settings.dangerZone.recover.confirmAction') }}
        </Button>
      </div>
    </Modal>

    <Modal v-model:open="resetConfirmOpen" :label="t('settings.dangerZone.reset.action')">
      <h3 class="modal-title">{{ t('settings.dangerZone.reset.confirmTitle') }}</h3>
      <p class="modal-body">{{ t('settings.dangerZone.reset.confirmBody') }}</p>
      <div class="modal-actions">
        <Button variant="ghost" :disabled="resetting" @click="cancelReset">
          {{ t('common.cancel') }}
        </Button>
        <Button variant="danger" :loading="resetting" @click="confirmReset">
          {{ t('settings.dangerZone.reset.confirmAction') }}
        </Button>
      </div>
    </Modal>

    <Modal v-model:open="clearCacheConfirmOpen" :label="t('settings.dangerZone.clearCache.action')">
      <h3 class="modal-title">{{ t('settings.dangerZone.clearCache.confirmTitle') }}</h3>
      <p class="modal-body">{{ t('settings.dangerZone.clearCache.confirmBody') }}</p>
      <div class="modal-actions">
        <Button variant="ghost" :disabled="clearingCache" @click="cancelClearCache">
          {{ t('common.cancel') }}
        </Button>
        <Button variant="warn" :loading="clearingCache" @click="confirmClearCache">
          {{ t('settings.dangerZone.clearCache.confirmAction') }}
        </Button>
      </div>
    </Modal>
  </main>
</template>

<style scoped>
.settings-view {
  min-height: 100%;
  background: var(--color-bg);
  color: var(--color-text);
  padding-bottom: 3rem;
}
@media (min-width: 1024px) {
  .settings-view {
    max-width: 42rem;
    margin-inline: auto;
  }
}
.topbar {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: calc(0.6rem + env(safe-area-inset-top)) 1rem 0.6rem;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}
.title {
  font-size: var(--text-lg);
  font-weight: 600;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 2.25rem;
  width: 2.25rem;
  border-radius: var(--radius-md);
  color: var(--color-text);
}
.icon-btn:hover {
  background: var(--color-elevated);
}
.icon-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.section {
  max-width: 46rem;
  margin: 1.25rem auto 0;
  padding: 0 1rem;
}
.section-title {
  font-size: var(--text-sm);
  font-weight: 600;
  margin-bottom: 0.75rem;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}
/* Every section used to have exactly one .row; "Progress tracking" stacks
   three, so give the second and later ones some breathing room. */
.row + .row {
  margin-top: 0.9rem;
}
.row-label {
  font-size: var(--text-base);
}
.hint {
  margin-top: 0.6rem;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.lead {
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  margin-bottom: 0.9rem;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}
.danger-item {
  margin-top: 1.25rem;
  padding-top: 1.25rem;
  border-top: 1px solid color-mix(in oklab, var(--color-danger) 20%, transparent);
}
.discord-link {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  height: 2.5rem;
  padding: 0 1rem;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: 500;
  transition: background-color var(--duration-fast, 150ms);
}
.discord-link:hover {
  background: var(--color-elevated);
}
.discord-link:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.section-danger {
  margin-top: 2.5rem;
  margin-bottom: 1.5rem;
  padding: 1rem;
  border: 1px solid color-mix(in oklab, var(--color-danger) 40%, transparent);
  border-radius: var(--radius-md);
  background: color-mix(in oklab, var(--color-danger) 6%, transparent);
}
.danger-title {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  /* Mixed toward the theme's own (guaranteed high-contrast) text colour rather
     than used raw — on the section's tinted background, --color-danger alone
     falls just under WCAG AA (4.15:1 vs 4.5:1 required) in the light theme. */
  color: color-mix(in oklab, var(--color-danger) 70%, var(--color-text) 30%);
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.modal-title {
  font-size: var(--text-lg);
  font-weight: 600;
  margin-bottom: 0.5rem;
}
.modal-body {
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  margin-bottom: 1.25rem;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
</style>
