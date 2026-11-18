import { createFetchTransport, resolveUrl, type Transport } from './transport'

interface Pending {
  path: string
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
}

/**
 * Transport backed by the data Web Worker (fetch + parse off the main thread).
 *
 * If the worker itself fails (its script didn't load, a WebView without module
 * workers, an uncaught error inside it), it never answers again, and every request
 * in flight would hang for the rest of the session. So on the worker's `error`
 * event this switches to the main-thread fetch transport for good, and re-issues
 * the requests that were waiting on the dead worker.
 */
export function createWorkerTransport(): Transport {
  const worker = new Worker(new URL('../../workers/data.worker.ts', import.meta.url), {
    type: 'module',
  })

  const pending = new Map<number, Pending>()
  let nextId = 1
  let fallback: Transport | null = null

  worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
    const { id, ok, result, error } = e.data
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    if (ok) p.resolve(result)
    else p.reject(new Error(error))
  }

  worker.onerror = () => {
    if (fallback) return
    fallback = createFetchTransport()
    worker.terminate()
    for (const p of pending.values()) fallback.fetchJson(p.path).then(p.resolve, p.reject)
    pending.clear()
  }

  return {
    fetchJson<T>(path: string): Promise<T> {
      if (fallback) return fallback.fetchJson<T>(path)
      const id = nextId++
      const url = resolveUrl(path)
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { path, resolve: resolve as (v: unknown) => void, reject })
        worker.postMessage({ id, url })
      })
    },
    setVersion(version: string) {
      if (!fallback) worker.postMessage({ cmd: 'setVersion', version })
    },
  }
}

/** True when Web Workers are available (false in SSR / some test envs). */
export function workersSupported(): boolean {
  return typeof Worker !== 'undefined'
}
