// Provide an in-memory IndexedDB for unit tests (matches the legacy suite).
import 'fake-indexeddb/auto'
import { beforeEach } from 'vitest'
import { _resetWriteGate } from '@/core/storage/idb'

// Import, recovery and reset hold the write gate until the page reloads, which a
// test never does.
beforeEach(() => _resetWriteGate())
