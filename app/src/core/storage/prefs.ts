import { idbCount, idbGet, storeConnection, type WriteClaim } from './idb'

/**
 * Tiny key/value store for app preferences (reader view options, last page),
 * kept separate from the asset cache (`murajah-assets`) and from migrating user
 * data (mistakes/progress, Phase 4/8). Prefs are small and non-critical: writes
 * are debounced by the caller and failures are swallowed so persistence never
 * blocks or breaks the reader.
 */
const DB_NAME = 'murajah-prefs'
const DB_VERSION = 1
const STORE = 'prefs'

const prefsStore = storeConnection(DB_NAME, DB_VERSION, STORE)

/**
 * Read a pref by key; resolves `undefined` if absent or on any error. With
 * `strict`, a failed read rejects instead, so a caller that saves what it loaded
 * can tell "never saved" from "couldn't read" and hold off.
 */
export async function getPref<T>(key: string, { strict = false }: { strict?: boolean } = {}): Promise<T | undefined> {
  try {
    return await prefsStore.read((s) => idbGet<T>(s, key))
  } catch (err) {
    if (strict) throw err
    return undefined
  }
}

/** Write a pref. Errors are swallowed (best-effort persistence) unless `strict`. */
export async function setPref(
  key: string,
  value: unknown,
  opts: { claim?: WriteClaim; strict?: boolean } = {},
): Promise<void> {
  try {
    await prefsStore.write((s) => s.put(value, key), opts)
  } catch (err) {
    if (opts.strict) throw err
    /* best-effort */
  }
}

/** Whether any pref has ever been saved (a signal of prior app use). Errors read as `false`. */
export async function hasAnyPref(): Promise<boolean> {
  try {
    return (await prefsStore.read((s) => idbCount(s))) > 0
  } catch {
    return false
  }
}

/** Remove a single pref by key. Errors are swallowed (best-effort). */
export async function deletePref(key: string): Promise<void> {
  try {
    await prefsStore.write((s) => s.delete(key))
  } catch {
    /* best-effort */
  }
}

/** Test hook: drop the cached connection so a fresh DB is opened next call. */
export function _resetPrefsDb(): void {
  prefsStore.reset()
}
