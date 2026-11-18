import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { IDBFactory, IDBDatabase as FakeIDBDatabase, IDBObjectStore as FakeIDBObjectStore } from 'fake-indexeddb'
import { setActivePinia, createPinia } from 'pinia'
import { useProgressStore } from '@/stores/progress'
import { usePlanStore } from '@/stores/plan'
import { useDayLogStore } from '@/stores/dayLog'
import { useHabitVersesStore } from '@/stores/habitVerses'
import { useMistakesStore } from '@/stores/mistakes'
import { useReaderStore } from '@/stores/reader'
import { useJournalStore } from '@/stores/journal'
import { useReadingTrailStore } from '@/stores/readingTrail'
import { useProgressPersistence, __resetProgressPersistence } from '@/composables/useProgressPersistence'
import { usePlanPersistence, __resetPlanPersistence } from '@/composables/usePlanPersistence'
import { useDayLogPersistence, __resetDayLogPersistence } from '@/composables/useDayLogPersistence'
import { useHabitVersesPersistence } from '@/composables/useHabitVersesPersistence'
import { useMistakesPersistence } from '@/composables/useMistakesPersistence'
import { useReaderPersistence } from '@/composables/useReaderPersistence'
import { useJournalPersistence } from '@/composables/useJournalPersistence'
import {
  _resetUserDataDb,
  deserializeProgress,
  loadDayLog,
  loadHabitVerseCursor,
  loadMistakes,
  loadPlan,
  loadProgress,
  saveDayLog,
  saveHabitVerseCursor,
  saveMistakes,
  savePlan,
  saveProgress,
  serializeProgress,
  type PlanConfig,
} from '@/core/storage/userData'
import { loadJournalEntry, saveJournalNote } from '@/core/storage/journalStorage'
import { getPref, setPref, _resetPrefsDb } from '@/core/storage/prefs'
import { exportUserData, importUserData } from '@/core/storage/exportImport'
import { resetApp } from '@/core/storage/resetApp'
import { claimWrites } from '@/core/storage/idb'
import { memorizationStats } from '@/core/memorization/progressView'
import type { DataClient } from '@/core/data'
import { stopLocalDay, useLocalDay } from '@/composables/useLocalDay'

const DEBOUNCE_MS = 300
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const settle = () => wait(DEBOUNCE_MS + 100)

const plan = (over: Partial<PlanConfig> = {}): PlanConfig => ({
  scope: { kind: 'all-memorized' },
  newFront: null,
  pace: {
    newPagesPerDay: 1,
    revisionPagesPerDay: 5,
    weakPagesPerDay: 2,
    daysPerWeek: 7,
    offDays: [],
  },
  habits: [],
  startDate: '2026-07-01',
  createdAt: '2026-07-01T00:00:00.000Z',
  revisionCursor: { lastPage: null, lastAdvanceDate: null },
  ...over,
})

/** No nav from the plan composable (the juz index isn't under test here). */
const noNav = {
  init: () => Promise.reject(new Error('offline')),
  getNavIndex: () => Promise.reject(new Error('offline')),
} as unknown as DataClient

/** Seed a progress record with these memorized pages. */
async function seedProgress(pages: number[]): Promise<void> {
  const p = deserializeProgress({
    memorized: pages,
    perfectRevisions: {},
    hasanah: 7,
  })
  await saveProgress(p)
}

/**
 * Make every IndexedDB read fail until restored, the way a transient engine
 * error does. Writes still work, which is exactly the dangerous combination: the
 * app sees nothing, and anything it saves lands on top of the real record.
 */
function failReads() {
  const fail = () => {
    throw new DOMException('read failed', 'UnknownError')
  }
  const get = vi.spyOn(FakeIDBObjectStore.prototype, 'get').mockImplementation(fail)
  const getAll = vi.spyOn(FakeIDBObjectStore.prototype, 'getAll').mockImplementation(fail)
  return {
    mockRestore() {
      get.mockRestore()
      getAll.mockRestore()
    },
  }
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  _resetUserDataDb()
  _resetPrefsDb()
  __resetProgressPersistence()
  __resetPlanPersistence()
  __resetDayLogPersistence()
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('R1: a failed read never lets the next save wipe the stored record', () => {
  it('progress: the listening-time tick after a failed load leaves the stored pages intact', async () => {
    await seedProgress([1, 2, 3])
    const progress = useProgressStore()
    const reads = failReads()
    await useProgressPersistence(progress).hydrate()
    reads.mockRestore()

    progress.addListeningSeconds(5) // what useListeningTime does every second
    await settle()

    expect([...(await loadProgress()).memorized]).toEqual([1, 2, 3])
  })

  it('hydrate reports a failed load, so a view can hold off acting on the data', async () => {
    await seedProgress([1])
    const reads = failReads()
    expect(await useProgressPersistence().hydrate()).toBe(false)
    expect(await usePlanPersistence(usePlanStore(), noNav).hydrate()).toBe(false)
    expect(await useDayLogPersistence().hydrate()).toBe(false)
    expect(await useMistakesPersistence().hydrate()).toBe(false)
    reads.mockRestore()
    expect(await useProgressPersistence().hydrate()).toBe(true)
    expect(await usePlanPersistence(usePlanStore(), noNav).hydrate()).toBe(true)
    expect(await useDayLogPersistence().hydrate()).toBe(true)
    expect(await useMistakesPersistence().hydrate()).toBe(true)
  })

  it('progress: the next hydrate retries the load, and saving resumes once it succeeds', async () => {
    await seedProgress([1, 2, 3])
    const progress = useProgressStore()
    const reads = failReads()
    await useProgressPersistence(progress).hydrate()
    reads.mockRestore()

    await useProgressPersistence(progress).hydrate() // the next view to mount
    expect([...progress.memorized]).toEqual([1, 2, 3])

    progress.setMemorized(4, true)
    await settle()
    expect([...(await loadProgress()).memorized].sort((a, b) => a - b)).toEqual([1, 2, 3, 4])
  })

  it('plan: a failed load is not followed by a save that deletes the stored plan', async () => {
    await savePlan(plan({ habits: ['recite-ayahs'] }))
    const store = usePlanStore()
    const reads = failReads()
    await usePlanPersistence(store, noNav).hydrate()
    reads.mockRestore()

    store.create(plan()) // the "create a plan" screen the user now sees
    await settle()
    expect((await loadPlan())?.habits).toEqual(['recite-ayahs'])
  })

  it('day log: the streak history survives a failed load', async () => {
    const log = new Map([
      [
        '2026-07-01',
        {
          date: '2026-07-01',
          completed: true,
          newMemorization: [],
          revision: [1],
          weak: [],
          habits: [],
        },
      ],
    ])
    await saveDayLog(log)
    const dayLog = useDayLogStore()
    const reads = failReads()
    await useDayLogPersistence(dayLog).hydrate()
    reads.mockRestore()

    dayLog.setPageDone('2026-07-02', 'revision', 2, true)
    await settle()
    expect((await loadDayLog()).get('2026-07-01')?.completed).toBe(true)
  })

  it('habit verses: a failed load does not reset the cursor to the first verse on disk', async () => {
    await saveHabitVerseCursor({
      completedThrough: 500,
      lastAdvanceDate: '2026-07-01',
    })
    const store = useHabitVersesStore()
    const reads = failReads()
    const persistence = useHabitVersesPersistence(store)
    await persistence.hydrate()
    reads.mockRestore()

    store.advance('2026-07-02')
    await settle()
    persistence.dispose()
    expect((await loadHabitVerseCursor()).completedThrough).toBe(500)
  })

  it('mistakes: a failed load does not replace every stored mark with the next one', async () => {
    await saveMistakes(new Map([[5, new Set([1, 2, 3])]]))
    const store = useMistakesStore()
    const reads = failReads()
    const persistence = useMistakesPersistence(store)
    await persistence.hydrate()
    reads.mockRestore()

    store.toggle(9, 99)
    await settle()
    persistence.dispose()
    expect([...((await loadMistakes()).get(5) ?? [])]).toEqual([1, 2, 3])
  })

  it('reading trails: a failed load does not save this session’s trail over the stored one', async () => {
    const stored = { qpc: [{ page: 77, at: 1 }], indopak: [] }
    await setPref('readingTrail', stored)
    const trail = useReadingTrailStore()
    const reads = failReads()
    await trail.hydrate()
    reads.mockRestore()

    trail.settle('qpc', 5)
    trail.visit('qpc', 300)
    await settle()
    expect(await getPref('readingTrail')).toEqual(stored)
  })

  it('export refuses to produce a backup from a failed read', async () => {
    await seedProgress([1, 2, 3])
    failReads()
    await expect(exportUserData()).rejects.toThrow()
  })
})

describe('R2: a connection the engine dropped is reopened', () => {
  it('a transaction on a dead connection is retried on a fresh one', async () => {
    await seedProgress([1])
    // WebKit's dropped connection: every transaction on it throws.
    const transaction = FakeIDBDatabase.prototype.transaction
    const dead = vi.spyOn(FakeIDBDatabase.prototype, 'transaction').mockImplementationOnce(() => {
      throw new DOMException('The database connection is closing.', 'InvalidStateError')
    })
    await seedProgress([1, 2])
    dead.mockRestore()
    expect(FakeIDBDatabase.prototype.transaction).toBe(transaction)
    expect([...(await loadProgress()).memorized]).toEqual([1, 2])
  })

  it('a failed open is not cached for the rest of the session', async () => {
    const open = indexedDB.open.bind(indexedDB)
    let calls = 0
    vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
      if (calls++ === 0) throw new DOMException('open failed', 'UnknownError')
      return open(name, version)
    })
    await seedProgress([7])
    expect([...(await loadProgress()).memorized]).toEqual([7])
  })

  it('a full reset is not left blocked by the app’s own open connection', async () => {
    await seedProgress([1])
    const outcome = await new Promise<string>((resolve) => {
      const req = indexedDB.deleteDatabase('murajah-userdata')
      req.onsuccess = () => resolve('deleted')
      req.onblocked = () => resolve('blocked')
    })
    expect(outcome).toBe('deleted')
  })
})

describe('R3: import, recovery and reset are not undone by a pending save', () => {
  it('a save still waiting from before an import does not overwrite the import', async () => {
    await seedProgress([1])
    const progress = useProgressStore()
    await useProgressPersistence(progress).hydrate()
    progress.setMemorized(2, true) // pending: the debounce hasn't fired

    await importUserData({
      progress: serializeProgress(
        deserializeProgress({
          memorized: [50, 51],
          perfectRevisions: {},
          hasanah: 0,
        }),
      ),
    })
    progress.addListeningSeconds(5) // audio still playing until the reload
    await settle()

    expect([...(await loadProgress()).memorized]).toEqual([50, 51])
  })

  it('a failed import lets the app keep saving', async () => {
    await seedProgress([1])
    const progress = useProgressStore()
    await useProgressPersistence(progress).hydrate()
    const reads = failReads()
    await expect(importUserData({ journal: {} })).rejects.toThrow()
    reads.mockRestore()

    progress.setMemorized(2, true)
    await settle()
    expect([...(await loadProgress()).memorized].sort((a, b) => a - b)).toEqual([1, 2])
  })

  it('a save whose first try failed does not retry past a gate claimed in the meantime', async () => {
    await seedProgress([1])
    const transaction = FakeIDBDatabase.prototype.transaction
    vi.spyOn(FakeIDBDatabase.prototype, 'transaction').mockImplementationOnce(function () {
      claimWrites() // an import starts while the first attempt is failing
      throw new DOMException('The database connection is closing.', 'InvalidStateError')
    })
    await seedProgress([1, 2]) // the stale save
    vi.mocked(FakeIDBDatabase.prototype.transaction).mockImplementation(transaction)
    expect([...(await loadProgress()).memorized]).toEqual([1])
  })

  it('a save after a full reset does not bring the old data back', async () => {
    await seedProgress([1, 2, 3])
    await resetApp()
    await saveProgress(
      deserializeProgress({
        memorized: [1, 2, 3],
        perfectRevisions: {},
        hasanah: 0,
      }),
    )
    expect((await loadProgress()).memorized.size).toBe(0)
  })
})

describe('R4: reader prefs keep a change made just before leaving', () => {
  it('a page turn inside the debounce window is written on dispose', async () => {
    const reader = useReaderStore()
    const persistence = useReaderPersistence(reader)
    await persistence.hydrate()
    reader.goToPage(321)
    await wait(0)
    persistence.dispose()
    await wait(30)
    expect((await getPref<{ page: number }>('reader'))?.page).toBe(321)
  })
})

describe('R5: pending saves are written when the page is hidden', () => {
  it('pagehide flushes a debounced progress save without waiting for the timer', async () => {
    const progress = useProgressStore()
    await useProgressPersistence(progress).hydrate()
    progress.setMemorized(12, true)
    await wait(0)
    window.dispatchEvent(new Event('pagehide'))
    await wait(30) // well inside the 300ms debounce
    expect((await loadProgress()).memorized.has(12)).toBe(true)
  })

  it('a journal note still inside its debounce is written on pagehide', async () => {
    const journal = useJournalStore()
    const persistence = useJournalPersistence(journal)
    journal.setNote('2026-07-01', 'typed, then the app was swiped away')
    persistence.scheduleNoteSave('2026-07-01')
    window.dispatchEvent(new Event('pagehide'))
    await wait(30)
    expect((await loadJournalEntry('2026-07-01')).note).toBe('typed, then the app was swiped away')
    persistence.dispose()
  })

  it('switching apps (visibility hidden) flushes too', async () => {
    const progress = useProgressStore()
    await useProgressPersistence(progress).hydrate()
    progress.setMemorized(13, true)
    await wait(0)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    visibility.mockRestore()
    await wait(30)
    expect((await loadProgress()).memorized.has(13)).toBe(true)
  })
})

describe('R9: loading a journal month never replaces a newer note in memory', () => {
  it('a note typed while the month was loading survives the load', async () => {
    await saveJournalNote('2026-07-01', 'old note', '2026-07-01T08:00:00.000Z')
    const journal = useJournalStore()
    const loading = journal.loadMonth(2026, 7)
    journal.setNote('2026-07-01', 'new note') // stamped now, later than disk
    await loading
    expect(journal.get('2026-07-01')?.note).toBe('new note')
  })

  it('an entry with no note of its own still picks up the stored one', async () => {
    await saveJournalNote('2026-07-01', 'stored', '2026-07-01T08:00:00.000Z')
    const journal = useJournalStore()
    journal.ensure('2026-07-01')
    await journal.loadMonth(2026, 7)
    expect(journal.get('2026-07-01')?.note).toBe('stored')
    expect((await loadJournalEntry('2026-07-01')).note).toBe('stored')
  })
})

describe('R10: average strength counts memorized pages only', () => {
  it('a cleared page’s leftover strength is not in the average', () => {
    const stats = memorizationStats({
      memorized: new Set([1, 2]),
      strength: new Map([
        [1, 40],
        [2, 60],
        [3, 100], // cleared, strength kept for a re-mark
      ]),
      mistakes: new Map(),
      hasanah: 0,
      totalPages: 604,
    })
    expect(stats.averageStrength).toBe(50)
  })
})

describe('R12: journal events land on the same day as Today', () => {
  afterEach(() => {
    vi.useRealTimers()
    stopLocalDay()
  })

  it('an event made before the late midnight tick goes on Today’s day, not the wall clock’s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-14T23:59:00'))
    stopLocalDay()
    useLocalDay() // Today's clock, still on the 14th
    vi.setSystemTime(new Date('2026-07-15T00:01:00')) // the rollover tick hasn't run yet

    useProgressStore().bulkMarkMemorized([1], true)
    await wait(30)

    expect((await loadJournalEntry('2026-07-14')).events.map((e) => e.type)).toEqual(['bulk-memorized'])
    expect((await loadJournalEntry('2026-07-15')).events).toEqual([])
  })
})
