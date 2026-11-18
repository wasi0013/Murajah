import { describe, it, expect, beforeEach } from 'vitest'
import { ref } from 'vue'
import { IDBFactory } from 'fake-indexeddb'
import { setActivePinia, createPinia } from 'pinia'
import { useToday } from '@/composables/useToday'
import { useProgressStore } from '@/stores/progress'
import { usePlanStore } from '@/stores/plan'
import { useDayLogStore } from '@/stores/dayLog'
import { useHabitVersesStore } from '@/stores/habitVerses'
import { useMistakesStore } from '@/stores/mistakes'
import { useQuizStore } from '@/stores/quiz'
import { useJournalStore } from '@/stores/journal'
import { useHabitVersesPersistence } from '@/composables/useHabitVersesPersistence'
import { useMistakesPersistence } from '@/composables/useMistakesPersistence'
import { useQuizPersistence } from '@/composables/useQuizPersistence'
import { useJournalPersistence } from '@/composables/useJournalPersistence'
import { juzBandSegments, buildJuzGroups } from '@/core/memorization/progressView'
import { daysSince } from '@/core/memorization/strengthBands'
import {
  _resetUserDataDb,
  loadHabitVerseCursor,
  loadMistakes,
  loadQuizAccuracy,
} from '@/core/storage/userData'
import { loadJournalEntry } from '@/core/storage/journalStorage'
import type { PlanConfig, PlanPace } from '@/core/storage/userData'

// 2026-07-15 is a Wednesday (getDay() === 3).
const TODAY = new Date('2026-07-15T09:00:00')
const TODAY_STR = '2026-07-15'
const YESTERDAY_STR = '2026-07-14'

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const flush = () => new Promise((r) => setTimeout(r, 0))

const pace = (over: Partial<PlanPace> = {}): PlanPace => ({
  newPagesPerDay: 1,
  revisionPagesPerDay: 5,
  weakPagesPerDay: 0,
  daysPerWeek: 7,
  offDays: [],
  ...over,
})

const planConfig = (over: Partial<PlanConfig> = {}): PlanConfig => ({
  scope: { kind: 'all-memorized' },
  newFront: null,
  pace: pace(),
  habits: [],
  startDate: TODAY_STR,
  createdAt: '2026-07-15T00:00:00.000Z',
  revisionCursor: { lastPage: null, lastAdvanceDate: null },
  ...over,
})

function setup(memorized: number[], config: Partial<PlanConfig> = {}) {
  const progress = useProgressStore()
  for (const p of memorized) progress.setMemorized(p, true)
  const plan = usePlanStore()
  plan.create(planConfig(config))
  return { today: useToday({ today: ref(TODAY), ready: ref(true) }), progress, plan, dayLog: useDayLogStore() }
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  _resetUserDataDb()
  setActivePinia(createPinia())
})

describe('Today: the revision chunk stays put while the day is worked', () => {
  it('memorizing today’s new page after finishing revision keeps the day complete', () => {
    // Five memorized pages, 3/day, cursor parked on 585 from yesterday: today's
    // chunk wraps, [586, 582, 583].
    const { today, dayLog } = setup(range(582, 586), {
      newFront: { layout: 'qpc', nextPage: 587 },
      pace: pace({ revisionPagesPerDay: 3 }),
      revisionCursor: { lastPage: 585, lastAdvanceDate: YESTERDAY_STR },
    })
    expect(today.revision.value).toEqual([586, 582, 583])

    for (const p of [586, 582, 583]) today.complete('revision', p)
    today.complete('newMemorization', 587)

    expect(today.revision.value).toEqual([586, 582, 583])
    expect(today.allDone.value).toBe(true)
    expect(dayLog.get(TODAY_STR)!.completed).toBe(true)
  })

  it('a page memorized today is not also queued for revision today', () => {
    const { today } = setup([1, 2], { newFront: { layout: 'qpc', nextPage: 3 } })
    expect(today.revision.value).toEqual([1, 2])

    today.complete('newMemorization', 3)

    expect(today.revision.value).toEqual([1, 2])
    expect(today.totalTasks.value).toBe(3)
  })
})

describe('Today: the new-memorization front', () => {
  it('finishing the second new page first does not skip the front page', () => {
    const { today, plan } = setup([], {
      newFront: { layout: 'qpc', nextPage: 10 },
      pace: pace({ newPagesPerDay: 2, revisionPagesPerDay: 0 }),
    })
    expect(today.newMemorization.value).toEqual([10, 11])

    today.complete('newMemorization', 11)

    expect(plan.newFront?.nextPage).toBe(10)
    expect(today.newMemorization.value).toContain(10)
  })

  it('follows a front page that was marked memorized from Progress', () => {
    const { plan, progress } = setup([], { newFront: { layout: 'qpc', nextPage: 10 } })

    progress.toggleMemorized(10)

    expect(plan.newFront?.nextPage).toBe(11)
  })

  it('never walks an Indopak-layout front past the canonical 604 pages', () => {
    const { today, plan } = setup([], {
      newFront: { layout: 'indopak', nextPage: 604 },
      pace: pace({ revisionPagesPerDay: 0 }),
    })
    expect(today.newMemorization.value).toEqual([604])

    today.complete('newMemorization', 604)

    expect(plan.newFront).toBeNull()
    expect(today.newMemorization.value).toEqual([604])
  })
})

describe('Today: the streak flag follows the day once data is loaded', () => {
  it('credits the day when the last open task drops out without a tap', async () => {
    const { today, plan, dayLog } = setup([1, 2])
    today.complete('revision', 1)
    expect(dayLog.get(TODAY_STR)!.completed).toBe(false)

    // Cutting the daily revision budget leaves only the finished page.
    plan.updatePace({ revisionPagesPerDay: 1 })
    await flush()

    expect(today.allDone.value).toBe(true)
    expect(dayLog.get(TODAY_STR)!.completed).toBe(true)
    expect(plan.config!.revisionCursor).toEqual({ lastPage: 1, lastAdvanceDate: TODAY_STR })
  })

  it('does not write the flag before the caller says the data is loaded', async () => {
    const progress = useProgressStore()
    progress.setMemorized(1, true)
    const plan = usePlanStore()
    plan.create(planConfig())
    const dayLog = useDayLogStore()
    dayLog.setPageDone(TODAY_STR, 'revision', 1, true)
    useToday({ today: ref(TODAY) }) // no ready signal at all (MarkPageView): never reconciles
    const ready = ref(false)
    useToday({ today: ref(TODAY), ready })
    await flush()
    expect(dayLog.get(TODAY_STR)!.completed).toBe(false)

    ready.value = true
    await flush()
    expect(dayLog.get(TODAY_STR)!.completed).toBe(true)
  })

  it('a juz scope whose nav index has not loaded yields no task set yet', () => {
    const progress = useProgressStore()
    progress.setMemorized(582, true)
    const plan = usePlanStore()
    plan.create(planConfig({ scope: { kind: 'juz', juz: [30] } }))
    const today = useToday({ today: ref(TODAY) })

    expect(plan.scopeReady).toBe(false)
    expect(today.tasks.value).toBeNull()
  })
})

describe('Persistence: a pending write survives the view unmounting', () => {
  it('habit-verse cursor', async () => {
    const store = useHabitVersesStore()
    const persistence = useHabitVersesPersistence(store)
    await persistence.hydrate()
    store.advance(TODAY_STR)
    await flush()
    persistence.dispose()
    await new Promise((r) => setTimeout(r, 50))
    expect((await loadHabitVerseCursor()).lastAdvanceDate).toBe(TODAY_STR)
  })

  it('mistakes', async () => {
    const store = useMistakesStore()
    const persistence = useMistakesPersistence(store)
    await persistence.hydrate()
    store.toggle(5, 1234)
    await flush()
    persistence.dispose()
    await new Promise((r) => setTimeout(r, 50))
    expect((await loadMistakes()).get(5)?.has(1234)).toBe(true)
  })

  it('quiz accuracy', async () => {
    const store = useQuizStore()
    const persistence = useQuizPersistence(store)
    await persistence.hydrate()
    store.record(7, true)
    await flush()
    persistence.dispose()
    await new Promise((r) => setTimeout(r, 50))
    expect((await loadQuizAccuracy()).get(7)).toEqual([1])
  })

  it('journal note typed just before the day sheet closes', async () => {
    const journal = useJournalStore()
    const persistence = useJournalPersistence(journal)
    journal.setNote(TODAY_STR, 'last words')
    persistence.scheduleNoteSave(TODAY_STR)
    persistence.dispose()
    await new Promise((r) => setTimeout(r, 50))
    expect((await loadJournalEntry(TODAY_STR)).note).toBe('last words')
  })
})

describe('Progress: cleared pages stop showing a strength colour', () => {
  it('juz bar segments only count memorized pages', () => {
    const groups = buildJuzGroups({ '1': 1, '2': 21 }, 604)
    const strength = new Map([
      [1, 40],
      [2, 40],
    ])
    const reviewData = new Map()
    // Page 2 was bulk-marked, then cleared: strength is kept for a later re-mark.
    const segments = juzBandSegments(groups[0], new Set([1]), strength, reviewData, TODAY)
    expect(segments).toEqual([{ rank: 2, percent: 5 }])
  })
})

describe('Progress: days since last revision uses the local calendar', () => {
  it('a page revised today reads 0 days, whatever the UTC date is', () => {
    // Just after local midnight and just before the next one: in any zone off
    // UTC, one of these falls on a different UTC calendar date.
    expect(daysSince(TODAY_STR, new Date('2026-07-15T00:30:00'))).toBe(0)
    expect(daysSince(TODAY_STR, new Date('2026-07-15T23:30:00'))).toBe(0)
  })
})

describe('Today: a revision done elsewhere ticks off its task', () => {
  it('Progress’s “Revised today” on a revision page marks that task done, paying once', () => {
    const { today, progress } = setup([1, 2])
    const before = progress.hasanah
    today.creditOutsideRevision(1, () => progress.recordPerfectRevision(1))
    const paid = progress.hasanah - before

    expect(today.isDone('revision', 1)).toBe(true)
    expect(today.complete('revision', 1)).toBe(false) // a later tap on the row
    expect(progress.hasanah - before).toBe(paid)
  })

  it('finishing the day that way credits the streak and moves the rotation on', () => {
    const { today, progress, dayLog, plan } = setup([1, 2])
    today.complete('revision', 1)
    today.creditOutsideRevision(2, () => progress.markReviewed(2)) // read in the reader

    expect(dayLog.get(TODAY_STR)!.completed).toBe(true)
    expect(plan.config!.revisionCursor.lastAdvanceDate).toBe(TODAY_STR)
  })

  it('a weak page stays listed, ticked, after the revision lifts it out of the weak range', () => {
    const { today, progress } = setup(range(1, 5), { pace: pace({ revisionPagesPerDay: 0, weakPagesPerDay: 1 }) })
    const mistakes = useMistakesStore()
    for (let w = 1; w <= 40; w++) mistakes.toggle(3, w)
    expect(today.weakReinforcement.value).toEqual([3])

    today.creditOutsideRevision(3, () => {
      progress.recordPerfectRevision(3)
      mistakes.setAll(new Map()) // weakness falls with the review
    })

    expect(today.weakReinforcement.value).toEqual([3])
    expect(today.isDone('weak', 3)).toBe(true)
  })

  it('a page that isn’t on today’s list only records the review', () => {
    const { today, progress, dayLog } = setup([1, 2], { pace: pace({ revisionPagesPerDay: 1 }) })
    expect(today.revision.value).toEqual([1])
    let recorded = 0
    today.creditOutsideRevision(2, () => recorded++)

    expect(recorded).toBe(1)
    expect(dayLog.get(TODAY_STR)?.revision ?? []).toEqual([])
    expect(progress.memorized.has(2)).toBe(true)
  })

  it('ticks nothing before the task set has loaded', () => {
    const progress = useProgressStore()
    progress.setMemorized(1, true)
    usePlanStore().create(planConfig())
    const today = useToday({ today: ref(TODAY), ready: ref(false) })
    let recorded = 0
    today.creditOutsideRevision(1, () => recorded++)

    expect(recorded).toBe(1)
    expect(today.isDone('revision', 1)).toBe(false)
  })
})
