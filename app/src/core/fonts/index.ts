import { FontLoader } from './fontLoader'
import { createFontCache, type FontCache } from './fontCache'
import { createFetchTransport } from '@/core/data/transport'

export { FontLoader } from './fontLoader'
export { createFontCache, type FontCache } from './fontCache'
export * from './fontPaths'
export * from './types'

let loaderSingleton: FontLoader | null = null
let cacheSingleton: FontCache | null = null

/** Shared app-wide FontCache (lazily created) — the same instance `FontLoader`
 * uses internally, so concurrent font requests share one cache with no
 * duplicate work. */
function sharedFontCache(): FontCache {
  if (!cacheSingleton) cacheSingleton = createFontCache()
  return cacheSingleton
}

/**
 * Shared app-wide FontLoader (lazily created). Its transport only ever fetches
 * the (tiny) font manifest, so a main-thread fetch: it used to start a second
 * data worker for this one request, and wait for that worker's script to load.
 */
export function getFontLoader(): FontLoader {
  if (!loaderSingleton) loaderSingleton = new FontLoader(createFetchTransport(), sharedFontCache())
  return loaderSingleton
}
