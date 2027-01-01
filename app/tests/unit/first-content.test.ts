import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Module state (the one-shot signal) is per import, so each test loads a fresh copy.
async function load() {
  vi.resetModules()
  return import('@/core/perf/firstContent')
}

describe('afterFirstContent', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('waits for markFirstContent, not the fallback', async () => {
    const { afterFirstContent, markFirstContent } = await load()
    const done = vi.fn()
    void afterFirstContent(10_000).then(done)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(done).not.toHaveBeenCalled()
    markFirstContent()
    await vi.advanceTimersByTimeAsync(2_100) // idle callback (or its timeout)
    expect(done).toHaveBeenCalled()
  })

  it('falls back after the timeout when no view marks first content', async () => {
    const { afterFirstContent } = await load()
    const done = vi.fn()
    void afterFirstContent(10_000).then(done)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3_100)
    expect(done).toHaveBeenCalled()
  })

  it('resolves promptly when content was marked before the call', async () => {
    const { afterFirstContent, markFirstContent } = await load()
    markFirstContent()
    const done = vi.fn()
    void afterFirstContent(10_000).then(done)
    await vi.advanceTimersByTimeAsync(2_100)
    expect(done).toHaveBeenCalled()
  })
})
