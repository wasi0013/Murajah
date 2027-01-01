import { describe, it, expect } from 'vitest'
import { router } from '@/router'
import { READER_PATH_RE } from '@/router/readerPaths'

// Route names whose component is ReaderView (see router/index.ts).
const READER_NAMES = new Set(['home', 'reader', 'read-page', 'read-surah', 'read-ayah', 'read-slug'])

const SAMPLES = [
  '/',
  '/read/qpc/5',
  '/read/indopak/12',
  '/page/3',
  '/2',
  '/2/255',
  '/al-fatihah',
  '/an-nas/',
  '/disabled',
  '/mushaf',
  '/mushaf/50',
  '/today',
  '/quiz',
  '/memorize',
  '/progress',
  '/contents',
  '/live',
  '/listen',
  '/settings',
  '/download',
  '/tos',
  '/privacy',
  '/preview',
  '/preview/page/3',
  '/preview/2/255',
  '/preview/2/255-257',
]

describe('READER_PATH_RE (build-time reader preload)', () => {
  it.each(SAMPLES)('matches %s exactly when the router opens the reader there', (path) => {
    const name = String(router.resolve(path).name)
    expect(READER_PATH_RE.test(path)).toBe(READER_NAMES.has(name))
  })

  it("excludes every other route's first path segment", () => {
    for (const route of router.getRoutes()) {
      const seg = route.path.split('/')[1]
      if (!seg || seg.startsWith(':') || READER_NAMES.has(String(route.name))) continue
      expect(READER_PATH_RE.test(`/${seg}`), `/${seg} (${String(route.name)})`).toBe(false)
    }
  })
})
