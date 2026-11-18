import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useToday } from './useToday'
import { usePlanPersistence } from './usePlanPersistence'
import { useProgressPersistence } from './useProgressPersistence'
import { useDayLogPersistence } from './useDayLogPersistence'
import { useQuizPersistence } from './useQuizPersistence'

/**
 * Lets a screen outside Today (the reader, the mushaf, Progress's page sheet)
 * tick off Today's task for a page it just revised — see `useToday`'s
 * `creditOutsideRevision`. Loads what Today's lists are built from: the plan, the
 * day log, progress and quiz accuracy. Mistakes are read as already loaded by the
 * host screen (the reader's `useMistakes`, ProgressView); a second binding here
 * could overwrite a mark made while it loaded.
 *
 * Until every load has succeeded, `credit` just runs the review: ticking a row
 * from a half-loaded task set could tick the wrong one, and a store whose load
 * failed doesn't save.
 */
export function useOutsideRevisionCredit() {
  const ready = ref(false)
  const today = useToday({ ready })
  const planPersistence = usePlanPersistence()
  const progressPersistence = useProgressPersistence()
  const dayLogPersistence = useDayLogPersistence()
  const quizPersistence = useQuizPersistence()

  onMounted(() => {
    void Promise.all([
      planPersistence.hydrate(),
      progressPersistence.hydrate(),
      dayLogPersistence.hydrate(),
      quizPersistence.hydrate(),
    ]).then((loaded) => (ready.value = loaded.every(Boolean)))
  })
  onBeforeUnmount(() => quizPersistence.dispose())

  /** Run `record` (the screen's own review write), then tick the page's Today task. */
  function credit(page: number, record: () => void): void {
    today.creditOutsideRevision(page, record)
  }

  return { credit }
}
