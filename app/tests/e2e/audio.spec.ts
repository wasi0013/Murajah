import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

// Audio (Phase 7). Drives the real player UI against the built app. Actual audio
// bytes stream from external CDNs and can't play deterministically in CI, so these
// assert the wiring and UI states (grain, reciter, AB-repeat, layout gating, live,
// record) rather than audible playback — which is unit-covered by the engine tests.

async function openReaderPlayer(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Recitation audio' }).click()
  await expect(page.locator('.player')).toBeVisible()
}

/**
 * A minimal valid mono PCM WAV (silence), long enough to actually let a real
 * `<audio>` element's `currentTime` advance for a few seconds of real playback.
 * Browsers determine playability from the response's `Content-Type`, not the
 * request's URL suffix, so this can stand in for a `.mp3` request. Used to test
 * real elapsed-time behavior (e.g. AB-repeat marking two genuinely different
 * timestamps) without depending on the external CDNs actually being reachable
 * from CI — this suite otherwise deliberately avoids relying on that (see the
 * top-of-file note).
 */
function silentWav(seconds: number, sampleRate = 8000): Buffer {
  const frames = seconds * sampleRate
  const dataSize = frames * 2 // 16-bit mono
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28) // byte rate
  buf.writeUInt16LE(2, 32) // block align
  buf.writeUInt16LE(16, 34) // bits per sample
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  // Remaining bytes are already zeroed (silence) by Buffer.alloc.
  return buf
}

/** Serve every recitation-audio request as real, locally-decodable silence. */
async function mockPlayableAudio(page: Page, seconds = 5): Promise<void> {
  const wav = silentWav(seconds)
  await page.route(/\.mp3(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'audio/wav', body: wav }),
  )
}

test('crosses an ayah boundary from the prefetched in-memory copy and keeps playing (background-stop fix)', async ({ page }) => {
  // BUG regression: with the phone locked, long sessions stopped after a few
  // pages because every boundary needed a fresh network request at the one
  // silent moment the OS may cut a background page off. The engine now
  // downloads the next item while the current one plays and swaps to it as a
  // `blob:` URL inside `ended`. Unit tests fake fetch/Blob/object URLs; this
  // proves the real chain (CORS fetch → Blob → object URL → <audio> → play())
  // works in a real browser. The engine's element is detached (`new Audio()`),
  // so capture it by wrapping the constructor.
  await page.addInitScript(() => {
    const Native = window.Audio
    const seen: HTMLAudioElement[] = []
    ;(window as unknown as { __audios: HTMLAudioElement[] }).__audios = seen
    window.Audio = function (src?: string) {
      const el = new Native(src)
      seen.push(el)
      return el
    } as unknown as typeof Audio
  })
  const wav = silentWav(1)
  await page.route(/\.mp3(\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      // The prefetch is a CORS fetch(); the real hosts all send this header.
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: wav,
    }),
  )
  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'Play', exact: true }).click()

  const audioState = () =>
    page.evaluate(() => {
      const el = (window as unknown as { __audios: HTMLAudioElement[] }).__audios.at(-1)
      return el ? { src: el.src, paused: el.paused, time: el.currentTime } : null
    })
  await expect.poll(async () => (await audioState())?.src ?? '', { timeout: 15_000 }).toMatch(/^blob:/)
  await expect.poll(async () => (await audioState())?.time ?? 0, { timeout: 5_000 }).toBeGreaterThan(0.2)
  expect((await audioState())?.paused).toBe(false)
})

test('the headphones control opens the mini-player', async ({ page }) => {
  await openReaderPlayer(page)
  await expect(page.getByRole('radio', { name: 'Verse' })).toBeVisible()
})

for (const { name, size } of [
  { name: 'desktop', size: { width: 1280, height: 720 } },
  { name: 'mobile', size: { width: 390, height: 844 } },
]) {
  test(`the docked player leaves the page's last line and page nav reachable (${name})`, async ({ page }) => {
    // BUG regression: on desktop nothing reserved room for the fixed player
    // (only the mobile tab bar was lifted above it), so scrolled to the bottom
    // it still covered the last verse and the previous/revision/next buttons.
    await page.setViewportSize(size)
    await openReaderPlayer(page)
    await page.getByRole('button', { name: 'More controls' }).click() // the tallest the player gets
    const nav = page.getByRole('navigation', { name: 'Page navigation' })
    await expect(nav).toBeVisible()
    await page.locator('.app-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))

    // Sub-pixel slack: on Linux CI the gap comes out at -1/64px. The scroll
    // offset snaps to whole pixels, so a fraction of a pixel of the content can
    // stay below the scroll area; invisible, unlike the bug this guards (the
    // player covering the whole nav row).
    await expect
      .poll(async () => {
        const navBox = await nav.boundingBox()
        const playerBox = await page.locator('.player').boundingBox()
        return navBox && playerBox ? playerBox.y - (navBox.y + navBox.height) : -100
      })
      .toBeGreaterThan(-1)
    await nav.getByRole('button', { name: 'Page revision' }).click({ trial: true })
  })

  test(`the minimized player floats clear of the tab bar and the page nav (${name})`, async ({ page }) => {
    await page.setViewportSize(size)
    await openReaderPlayer(page)
    await page.getByRole('button', { name: 'Minimize player' }).click()
    const fab = page.getByRole('button', { name: 'Show player' })
    await expect(fab).toBeVisible()
    await expect(page.locator('.player')).toHaveCount(0)

    const nav = page.getByRole('navigation', { name: 'Page navigation' })
    await page.locator('.app-content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect
      .poll(async () => {
        const navBox = await nav.boundingBox()
        const fabBox = await fab.boundingBox()
        return navBox && fabBox ? fabBox.y - (navBox.y + navBox.height) : -1
      })
      .toBeGreaterThanOrEqual(0)
    if (name === 'mobile') {
      const tabsBox = await page.locator('.shell-tabbar').boundingBox()
      const fabBox = await fab.boundingBox()
      expect(fabBox!.y + fabBox!.height).toBeLessThanOrEqual(tabsBox!.y)
    }
  })
}

test('minimizing keeps playback going, survives a view change, and its close button quits audio', async ({ page }) => {
  await page.addInitScript(() => {
    const Native = window.Audio
    const seen: HTMLAudioElement[] = []
    ;(window as unknown as { __audios: HTMLAudioElement[] }).__audios = seen
    window.Audio = function (src?: string) {
      const el = new Native(src)
      seen.push(el)
      return el
    } as unknown as typeof Audio
  })
  const wav = silentWav(30)
  await page.route(/\.mp3(\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: wav,
    }),
  )
  const audioState = () =>
    page.evaluate(() => {
      const el = (window as unknown as { __audios: HTMLAudioElement[] }).__audios.at(-1)
      return el ? { paused: el.paused, time: el.currentTime } : null
    })

  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => (await audioState())?.time ?? 0, { timeout: 15_000 }).toBeGreaterThan(0.2)

  await page.getByRole('button', { name: 'Minimize player' }).click()
  const fab = page.getByRole('button', { name: 'Show player' })
  await expect(fab).toBeVisible()
  const before = (await audioState())!.time
  await expect.poll(async () => (await audioState())?.time ?? 0).toBeGreaterThan(before + 0.3)
  expect((await audioState())?.paused).toBe(false)

  // Still minimized on another view that docks the player.
  await page.getByRole('button', { name: 'Mushaf' }).first().click()
  await expect(page).toHaveURL(/mushaf/)
  await expect(fab).toBeVisible()
  await expect(page.locator('.player')).toHaveCount(0)

  await fab.click()
  await expect(page.locator('.player')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Minimize player' }).click()
  await page.getByRole('button', { name: 'Close player' }).click()
  await expect(fab).toHaveCount(0)
  await expect(page.locator('.player')).toHaveCount(0)
  await expect.poll(async () => (await audioState())?.paused).toBe(true)

  // The next open starts full size again.
  await page.getByRole('button', { name: 'Recitation audio' }).click()
  await expect(page.locator('.player')).toBeVisible()
})

test('the grain toggle switches between Verse and Page', async ({ page }) => {
  await openReaderPlayer(page)
  const verse = page.getByRole('radio', { name: 'Verse' })
  const pageGrain = page.getByRole('radio', { name: 'Page' })
  await expect(verse).toHaveAttribute('aria-checked', 'true')
  await pageGrain.click()
  await expect(pageGrain).toHaveAttribute('aria-checked', 'true')
})

test('the tray shows repeat/spaced-drill controls in verse grain and hides them in page grain', async ({ page }) => {
  // BUG regression: these used to render unconditionally, including in page
  // grain, where useQariPlayer never wires repeatCount/spaced into playback.
  await openReaderPlayer(page)
  await expect(page.getByRole('radio', { name: 'Verse' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'More controls' }).click()
  await expect(page.getByText('Repetition')).toBeVisible()

  await page.getByRole('radio', { name: 'Page' }).click()
  await expect(page.getByText('Repetition')).toHaveCount(0)
})

test('page mode is disabled in Indopak layout (decision 6)', async ({ page }) => {
  // Deep-link to an Indopak page, then open the player.
  await page.goto('/read/indopak/3')
  await page.getByRole('button', { name: 'Recitation audio' }).click()
  await expect(page.locator('.player')).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Page' })).toBeDisabled()
  await expect(page.getByRole('radio', { name: 'Verse' })).toBeEnabled()
})

test('the reciter picker lists reciters and selecting one updates the player', async ({ page }) => {
  await openReaderPlayer(page)
  await page.locator('.reciter').click()
  const option = page.getByRole('option', { name: 'Mishary Rashid Al Afasy' })
  await expect(option).toBeVisible()
  await option.click()
  await expect(page.locator('.reciter')).toHaveText('Mishary Rashid Al Afasy')
})

test('AB-repeat: setting A then B starts the loop (decision 7a)', async ({ page }) => {
  // Marking A and B needs two genuinely different timestamps to produce a real,
  // loopable region (a same-instant double-mark is a degenerate zero-width region
  // and correctly does NOT arm a loop — see the abRepeat.ts zero-width-region
  // fix). Real elapsed playback time is what a user would naturally produce, but
  // this suite can't rely on the external CDNs being reachable from CI, so a
  // locally-served silent WAV stands in for the recitation audio.
  await mockPlayableAudio(page)
  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.getByRole('button', { name: 'More controls' }).click()
  const a = page.locator('.chip.ab').first()
  const b = page.locator('.chip.ab').nth(1)
  const loop = page.getByRole('button', { name: 'Loop' })
  await expect(loop).toHaveAttribute('aria-pressed', 'false')
  await a.click()
  await page.waitForTimeout(1000)
  await b.click()
  await expect(loop).toHaveAttribute('aria-pressed', 'true') // auto-on when both set
})

test('AB-repeat: the Loop button is usable before any A/B marker is set, once audio has loaded', async ({ page }) => {
  // Regression: Loop used to be disabled until a marker existed, making "just loop
  // the whole thing" impossible without first fiddling with A/B. Before anything
  // has loaded there's no item to loop, and a tap used to do nothing at all, so
  // it waits for that. What it does when pressed (loop the whole item vs. from a
  // marker) is unit-covered in audio-engine.test.ts.
  await mockSeekableAudio(page, 5)
  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'More controls' }).click()
  const loop = page.getByRole('button', { name: 'Loop' })
  await expect(loop).toBeDisabled()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(loop).toBeEnabled({ timeout: 15_000 })
  await loop.click()
  await expect(loop).toHaveAttribute('aria-pressed', 'true')
})

test('the reader tags words with their verse for highlight sync', async ({ page }) => {
  await page.goto('/')
  // Words render from real data; each carries a data-verse anchor (7.4 mapping).
  const firstWord = page.locator('.surface .word').first()
  await expect(firstWord).toBeVisible({ timeout: 15_000 })
  await expect(firstWord).toHaveAttribute('data-verse', /^\d+:\d+$/)
})

test('a toggle changed right before closing the reader player still persists (BUG: dispose used to drop the debounced write)', async ({ page }) => {
  // Unlike Today/Listen, the reader/mushaf's AudioHost — and its persistence
  // instance — is mounted only while `audio.open` is true (v-if in ReaderView/
  // MushafView). Closing the player unmounts it immediately, well inside the
  // 300ms debounce, so this is the one path that actually exercises dispose()'s
  // flush rather than the normal debounced save.
  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'More controls' }).click()
  const loopList = page.getByLabel('Loop list')
  await expect(loopList).not.toBeChecked()
  await loopList.check()
  await page.getByRole('button', { name: 'Close player' }).click() // no wait — inside the debounce
  await expect(page.locator('.player')).toHaveCount(0)

  // Let the write that closing started commit: a reload aborts an IndexedDB
  // transaction still in flight, which is what made this fail one run in five.
  // Still well inside the 300ms debounce, so only the flush on close can pass it.
  await page.waitForTimeout(150)
  await page.reload()
  await page.getByRole('button', { name: 'Recitation audio' }).click()
  await page.getByRole('button', { name: 'More controls' }).click()
  await expect(page.getByLabel('Loop list')).toBeChecked()
})

test('the mushaf view opens the player over its visible spread', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/mushaf/3')
  await page.getByRole('button', { name: 'Recitation audio' }).click()
  await expect(page.locator('.player')).toBeVisible()
  // In QPC page numbering the mushaf offers page grain (double-page is unit-covered).
  await expect(page.getByRole('radio', { name: 'Page' })).toBeEnabled()
})

test('record panel opens with a record control', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Record your recitation' }).click()
  // Chromium supports MediaRecorder, so the record button shows (we don't capture).
  await expect(page.getByRole('button', { name: /Record page/ })).toBeVisible()
})

test('live recitation opens as a full view from More and a channel starts the embed', async ({ page }) => {
  // "More" is a mobile-only affordance — desktop unpacks it as an inline rail tab.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Live recitation/ }).click()
  await expect(page).toHaveURL(/\/live$/)
  await page.getByRole('button', { name: /Makkah Live/ }).click()
  await expect(page.locator('iframe[title="Live recitation stream"]')).toBeVisible()
})

/** Wait for running transitions so axe samples resting colours. */
async function settle(page: Page) {
  await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)))
    await frame()
    await frame()
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)))
  })
}

async function expectAxeClean(page: Page, label: string) {
  await settle(page)
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  expect(serious, `${label}: ${JSON.stringify(serious.map((v) => v.id))}`).toEqual([])
}

for (const theme of ['light', 'dark', 'sepia'] as const) {
  test(`player has no serious a11y violations — ${theme}`, async ({ page }) => {
    await openReaderPlayer(page)
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expectAxeClean(page, `${theme} — player`)
    // Expand the advanced tray and re-check.
    await page.getByRole('button', { name: 'More controls' }).click()
    await expect(page.getByRole('button', { name: 'Loop' })).toBeVisible()
    await expectAxeClean(page, `${theme} — tray`)
  })
}

// —— Player settings (user reports: A-B repeat, repeat count, reopening, auto-scroll) ——

/**
 * Serve every recitation file as silence the way the real hosts do: with CORS and
 * byte-range support, so a source can be seeked before it has fully downloaded
 * (an A-B loop back to an earlier ayah resumes at A that way). Also records each
 * `<audio>` the engine creates.
 */
async function mockSeekableAudio(page: Page, seconds: number): Promise<void> {
  await page.addInitScript(() => {
    const Native = window.Audio
    const seen: HTMLAudioElement[] = []
    ;(window as unknown as { __audios: HTMLAudioElement[] }).__audios = seen
    window.Audio = function (src?: string) {
      const el = new Native(src)
      seen.push(el)
      return el
    } as unknown as typeof Audio
  })
  const wav = silentWav(seconds)
  const headers = { 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes' }
  await page.route(/\.mp3(\?.*)?$/, (route) => {
    const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '')
    if (!m) return route.fulfill({ status: 200, contentType: 'audio/wav', headers, body: wav })
    const from = Number(m[1])
    const to = m[2] ? Number(m[2]) : wav.length - 1
    return route.fulfill({
      status: 206,
      contentType: 'audio/wav',
      headers: { ...headers, 'Content-Range': `bytes ${from}-${to}/${wav.length}` },
      body: wav.subarray(from, to + 1),
    })
  })
}

const elementTime = (page: Page) =>
  page.evaluate(() => (window as unknown as { __audios: HTMLAudioElement[] }).__audios.at(-1)?.currentTime ?? -1)

test('A on one ayah and B on the next loop back to A on the first ayah (BUG: A was dropped)', async ({ page }) => {
  await mockSeekableAudio(page, 3)
  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'More controls' }).click()
  const markA = page.getByRole('button', { name: /^A/ })
  const markB = page.getByRole('button', { name: /^B/ })
  await expect(markA).toBeDisabled() // nothing loaded yet: a tap would do nothing
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const now = page.locator('.now')
  await expect.poll(() => elementTime(page), { timeout: 15_000 }).toBeGreaterThan(1)
  await markA.click()

  await expect(now).toHaveText('Ayah 1:2', { timeout: 10_000 })
  await expect(markA).toContainText('1:1') // still set, naming its ayah
  await expect.poll(() => elementTime(page)).toBeGreaterThan(0.5)
  await markB.click() // loop 1:1 (from A) to 1:2 (to B)

  await expect(now).toHaveText('Ayah 1:1')
  await expect.poll(() => elementTime(page)).toBeGreaterThan(0.9) // resumed at A, not from 0
  await expect(now).toHaveText('Ayah 1:2', { timeout: 10_000 })
  await expect(now).toHaveText('Ayah 1:1', { timeout: 10_000 }) // and round again
  await expect(page.getByRole('button', { name: 'Loop', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('changing the repeat count keeps the ayah playing instead of restarting the page', async ({ page }) => {
  await mockSeekableAudio(page, 1)
  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'More controls' }).click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const now = page.locator('.now')
  await expect(now).toHaveText('Ayah 1:3', { timeout: 15_000 })
  await page.getByRole('button', { name: 'More repeats' }).click()
  // Watch through the rebuild: it used to land back on 1:1.
  const seen = new Set<string>()
  for (let i = 0; i < 15; i++) {
    seen.add(await now.innerText())
    await page.waitForTimeout(100)
  }
  expect([...seen].every((label) => /^Ayah 1:[34]$/.test(label))).toBe(true)
})

test('reopening the player on another page plays that page (BUG: it resumed the old queue)', async ({ page }) => {
  await mockSeekableAudio(page, 3)
  await openReaderPlayer(page)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.now')).toHaveText('Ayah 1:1', { timeout: 15_000 })
  await page.getByRole('button', { name: 'Close player' }).click()
  await page.getByRole('button', { name: 'Go to next page' }).click()
  await page.getByRole('button', { name: 'Go to next page' }).click()
  await expect(page.getByText('Page 3 / 604')).toBeVisible()

  await page.getByRole('button', { name: 'Recitation audio' }).click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.now')).toHaveText(/^Ayah 2:/, { timeout: 15_000 })
})

test('auto-scroll follows a verse playing behind the docked player on a phone (BUG: it counted as on screen)', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 390, height: 700 })
  await mockSeekableAudio(page, 4) // long enough that the next verse can't do the scrolling for it
  await page.goto('/read/page/50')
  await page.getByRole('button', { name: 'Recitation audio' }).click()
  await expect(page.locator('.player')).toBeVisible()

  // A verse that ends behind the player but still inside the window: the case
  // the old window-based check called "on screen" and never scrolled to.
  const hidden = await page.evaluate(() => {
    const playerTop = document.querySelector('.player')!.getBoundingClientRect().top
    const last = new Map<string, number>()
    for (const w of document.querySelectorAll<HTMLElement>('.surface .word[data-verse]')) {
      last.set(w.dataset.verse!, w.getBoundingClientRect().bottom)
    }
    for (const [verse, bottom] of last) if (bottom > playerTop && bottom <= window.innerHeight) return verse
    return null
  })
  test.skip(!hidden, 'no verse ends behind the player at this size')

  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.now')).toHaveText(`Ayah ${hidden}`, { timeout: 60_000 })
  await expect
    .poll(
      () =>
      page.evaluate((verse) => {
        const playerTop = document.querySelector('.player')!.getBoundingClientRect().top
        const words = [...document.querySelectorAll(`.surface .word[data-verse="${verse}"]`)]
        return Math.max(...words.map((w) => w.getBoundingClientRect().bottom)) <= playerTop
      }, hidden),
      { timeout: 2500 },
    )
    .toBe(true)
})

test.describe('the reader player failing to load', () => {
  // The worker's precache would serve the chunk this test needs to fail.
  test.use({ serviceWorkers: 'block' })

  test('keeps a paused Listen session: the reader only hides its own player', async ({ page }) => {
    // BUG regression: the reader closed the global player when its own copy
    // failed to load (offline), and closing now forgets the queue, so a paused
    // Listen session was wiped by merely opening the reader.
    await mockPlayableAudio(page)
    await page.route(/\/assets\/AudioHost-[^/]*\.js$/, (route) => route.abort())
    await page.goto('/listen')
    await page.locator('.row').first().click()
    const player = page.getByRole('region', { name: 'Recitation player' })
    await expect(player).toBeVisible()
    await player.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Back' }).click() // client-side, to the reader
    const trigger = page.getByRole('button', { name: 'Recitation audio' })
    await expect(trigger).toHaveAttribute('aria-pressed', 'false', { timeout: 10_000 })

    await page.goBack()
    await expect(page.getByRole('region', { name: 'Recitation player' })).toBeVisible()
  })
})
