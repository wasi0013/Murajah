import { describe, it, expect, vi, afterEach } from 'vitest'
import { createWorkerTransport } from '@/core/data/workerTransport'

/** A worker that never answers, like one whose script failed to load. */
class SilentWorker {
  static last: SilentWorker | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  terminated = false
  constructor() {
    SilentWorker.last = this
  }
  postMessage(): void {}
  terminate(): void {
    this.terminated = true
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createWorkerTransport', () => {
  it('falls back to fetch when the worker dies, including requests already waiting on it', async () => {
    vi.stubGlobal('Worker', SilentWorker)
    const fetchMock = vi.fn(async (url: string) =>
      new Response(JSON.stringify({ url }), { headers: { 'content-type': 'application/json' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const transport = createWorkerTransport()
    const waiting = transport.fetchJson<{ url: string }>('data/manifest.json')

    SilentWorker.last!.onerror!(new Event('error'))

    expect((await waiting).url).toContain('data/manifest.json')
    expect((await transport.fetchJson<{ url: string }>('data/nav.json')).url).toContain('data/nav.json')
    expect(SilentWorker.last!.terminated).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
