import { DataClient } from './dataClient'
import { createFetchTransport, type Transport } from './transport'
import { createWorkerTransport, workersSupported } from './workerTransport'

export { DataClient } from './dataClient'
export * from './types'

/** Build a DataClient using the Web Worker transport, falling back to fetch. */
export function createDataClient(): DataClient {
  // The manifest comes over a main-thread fetch (see DataClient's constructor).
  return new DataClient(getSharedTransport(), createFetchTransport())
}

let transportSingleton: Transport | null = null

/**
 * The app-wide JSON transport: one data worker for every DataClient request.
 * (The FontLoader used to start a second worker just for its manifest, so the
 * worker script loaded and started twice on boot.)
 */
export function getSharedTransport(): Transport {
  transportSingleton ??= workersSupported() ? createWorkerTransport() : createFetchTransport()
  return transportSingleton
}

let singleton: DataClient | null = null

/** Shared app-wide DataClient (lazily created). */
export function getDataClient(): DataClient {
  if (!singleton) singleton = createDataClient()
  return singleton
}
