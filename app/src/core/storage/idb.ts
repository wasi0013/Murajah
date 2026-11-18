// Minimal promise wrapper over IndexedDB (no dependencies), plus the shared
// connection + write gate the user-data and prefs databases go through.

export function openDb(
  name: string,
  version: number,
  upgrade: (db: IDBDatabase) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version)
    req.onupgradeneeded = () => upgrade(req.result)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export const idbGet = <T>(store: IDBObjectStore, key: IDBValidKey) =>
  promisify<T>(store.get(key) as IDBRequest<T>)

export const idbGetAll = <T>(source: IDBObjectStore | IDBIndex, query?: IDBValidKey | IDBKeyRange) =>
  promisify<T[]>(source.getAll(query) as IDBRequest<T[]>)

export const idbCount = (source: IDBObjectStore | IDBIndex) => promisify(source.count())

// —— Write gate ———————————————————————————————————————————————————————
// Backup import, legacy recovery and the full reset each rewrite (or delete)
// the stored data and then reload. Until that reload, every view's debounced
// save is still live and holds the *old* in-memory state; one firing after
// the import committed would write it straight back over the import. Claiming
// the gate drops every write that doesn't carry the claim, for the rest of
// the page's life (or until released on failure).

export type WriteClaim = symbol
let activeClaim: WriteClaim | null = null

export function claimWrites(): WriteClaim {
  activeClaim = Symbol('write-claim')
  return activeClaim
}

export function releaseWrites(claim: WriteClaim): void {
  if (activeClaim === claim) activeClaim = null
}

export function writesAllowed(claim?: WriteClaim): boolean {
  return activeClaim === null || activeClaim === claim
}

/** Test hook: drop any held claim (a real page reloads instead). */
export function _resetWriteGate(): void {
  activeClaim = null
}

export interface WriteOptions {
  /** Pass the gate held by {@link claimWrites}. */
  claim?: WriteClaim
  /** Re-run once after a failure (default). Off only for a write that isn't safe to apply twice. */
  retry?: boolean
}

// —— Shared connection ————————————————————————————————————————————————

export interface StoreConnection {
  /** The live connection, opening it if needed. */
  db(): Promise<IDBDatabase>
  /** One readonly transaction on the store. */
  read<T>(fn: (store: IDBObjectStore) => Promise<T>): Promise<T>
  /**
   * One readwrite transaction on the store. Resolves `false` without touching
   * the database when the write gate is held by someone else.
   */
  write(fn: (store: IDBObjectStore) => unknown, opts?: WriteOptions): Promise<boolean>
  /** Drop the cached connection (tests, or after a failure). */
  reset(): void
}

/**
 * One cached connection to a single-store database that heals itself. WebKit
 * drops IndexedDB connections while an app sits in the background, and a dead
 * connection fails every transaction from then on. Caching it forever (and
 * caching a failed open, too) meant nothing saved for the rest of the session
 * while the UI looked fine. So the cache is cleared when the connection closes,
 * when another context wants to upgrade or delete the database, and when an
 * open fails; and a transaction that fails is retried once on a fresh
 * connection. Every write here is a whole-value put or a read-modify-write in
 * one transaction, and a failed transaction never partly applies, so running
 * one again is safe.
 */
export function storeConnection(name: string, version: number, storeName: string): StoreConnection {
  let pending: Promise<IDBDatabase> | null = null

  function db(): Promise<IDBDatabase> {
    if (pending) return pending
    const opening = openDb(name, version, (d) => {
      if (!d.objectStoreNames.contains(storeName)) d.createObjectStore(storeName)
    }).then(
      (conn) => {
        const forget = () => {
          if (pending === opening) pending = null
        }
        conn.onclose = forget
        // A deleteDatabase (full reset) or an upgrade elsewhere waits on every
        // open connection; close ours so it isn't blocked until this tab dies.
        conn.onversionchange = () => {
          conn.close()
          forget()
        }
        return conn
      },
      (err) => {
        if (pending === opening) pending = null
        throw err
      },
    )
    pending = opening
    return opening
  }

  function discard(failed: Promise<IDBDatabase>): void {
    if (pending !== failed) return
    pending = null
    failed.then((conn) => conn.close()).catch(() => {})
  }

  /** One transaction, retried once on a fresh connection. `null` when `proceed` refuses it. */
  async function run<T>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => T | Promise<T>,
    retry: boolean,
    proceed: () => boolean = () => true,
  ): Promise<{ value: T } | null> {
    for (let attempt = 0; ; attempt++) {
      const conn = db()
      try {
        const opened = await conn
        // Asked on every attempt, right before the transaction opens: the write
        // gate can be claimed while this waits on the connection or between a
        // failed first try and its retry.
        if (!proceed()) return null
        const tx = opened.transaction(storeName, mode)
        const value = await fn(tx.objectStore(storeName))
        await txDone(tx)
        return { value }
      } catch (err) {
        if (!retry || attempt > 0) throw err
        discard(conn)
      }
    }
  }

  return {
    db,
    read: async (fn) => (await run('readonly', fn, true))!.value,
    async write(fn, { claim, retry = true } = {}) {
      // Checked up front too, so a refused write doesn't reopen (and so recreate)
      // a database a reset just deleted.
      if (!writesAllowed(claim)) return false
      return (await run('readwrite', fn, retry, () => writesAllowed(claim))) !== null
    },
    reset() {
      pending = null
    },
  }
}
