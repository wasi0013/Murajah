#!/usr/bin/env node
/**
 * Per-route first-load budgets, computed from the built import graph (run after
 * `npm run build`, as part of `npm run size`).
 *
 * size-limit's budgets are lists of chunk-name globs, and those lists went
 * stale as chunks were merged and renamed: most no longer matched any file, so
 * the "initial JS" budgets quietly measured less than a route actually loads.
 * This walks the real static-import graph instead: a route's first-load cost
 * is the entry chunk, the route's own chunk and everything either statically
 * imports, plus the CSS Vite attaches to those chunks (found by name, the
 * chunk's CSS shares its base name).
 */
import { readFileSync, readdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ASSETS = fileURLToPath(new URL('../dist/assets/', import.meta.url))

/** Route chunk (by the component's file name) → gzip budget in kB, JS + CSS. */
const BUDGETS = [
  { route: 'reader (/)', chunk: 'ReaderView', limitKb: 125 },
  { route: 'today', chunk: 'TodayView', limitKb: 125 },
  { route: 'quiz', chunk: 'QuizView', limitKb: 125 },
  { route: 'mushaf', chunk: 'MushafView', limitKb: 125 },
]

const files = readdirSync(ASSETS)
const gz = (f) => gzipSync(readFileSync(ASSETS + f), { level: 9 }).length
const staticImports = (f) =>
  [...readFileSync(ASSETS + f, 'utf8').matchAll(/(?:import|from)\s*["'`]\.\/([\w.-]+\.js)["'`]/g)].map((m) => m[1])

function closure(start) {
  const seen = new Set()
  const walk = (f) => {
    if (seen.has(f) || !files.includes(f)) return
    seen.add(f)
    for (const dep of staticImports(f)) walk(dep)
  }
  walk(start)
  return seen
}

function find(prefix) {
  const hits = files.filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.js'))
  if (hits.length !== 1) throw new Error(`expected one ${prefix}-*.js chunk, found ${hits.length}`)
  return hits[0]
}

// The entry is the chunk index.html loads.
const html = readFileSync(fileURLToPath(new URL('../dist/index.html', import.meta.url)), 'utf8')
const entry = html.match(/<script type="module" crossorigin src="\/assets\/([^"]+\.js)"/)?.[1]
if (!entry) throw new Error('entry chunk not found in dist/index.html')

let failed = false
for (const { route, chunk, limitKb } of BUDGETS) {
  const js = new Set([...closure(entry), ...closure(find(chunk))])
  const css = new Set()
  for (const f of js) {
    const base = f.replace(/-[\w-]+\.js$/, '')
    for (const c of files) if (c.endsWith('.css') && c.startsWith(`${base}-`)) css.add(c)
  }
  const bytes = [...js, ...css].reduce((sum, f) => sum + gz(f), 0)
  const kb = bytes / 1024
  const ok = kb <= limitKb
  if (!ok) failed = true
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${route}: ${kb.toFixed(1)} kB gzip (${js.size} JS + ${css.size} CSS files), limit ${limitKb} kB`,
  )
}
if (failed) process.exit(1)
