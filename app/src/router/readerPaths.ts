// Which URL paths open the reader (ReaderView). Used at build time (vite.config.ts)
// to start downloading the reader's code alongside the entry bundle on those
// paths, instead of only once the router has run. Kept dependency-free so the
// Vite config can import it. tests/unit/reader-paths.test.ts checks it against
// the real route table, so a new route can't silently drift out of sync.

/** First path segments owned by a route other than the reader. */
export const NON_READER_SECTIONS = [
  'disabled',
  'mushaf',
  'today',
  'quiz',
  'memorize',
  'progress',
  'contents',
  'live',
  'listen',
  'settings',
  'download',
  'tos',
  'privacy',
  'preview',
]

/**
 * `/`, `/read/:layout/:page`, `/page/:page`, `/:surah`, `/:surah/:ayah` and
 * `/:slug` (plus `/index.html`, the PWA start URL), minus the sections above.
 */
export const READER_PATH_RE = new RegExp(
  `^/(?!(?:${NON_READER_SECTIONS.join('|')})(?:/|$))` +
    `(?:index\\.html|read/[^/]+/[^/]+|page/\\d+|\\d{1,3}(?:/\\d+)?|[a-z][a-z0-9-]*)?/?$`,
)
