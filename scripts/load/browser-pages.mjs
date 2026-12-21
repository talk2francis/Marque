// Browser page loads (21 Dec 2026, proposed for review). The read mix (read-mix.js) never requests the redesigned
// marketplace or Positions pages, and k6 fetches no images, scripts or fonts. This step loads those pages in a real
// headless Chromium the way a visitor does, before the k6 stages, and records what a visitor waits for and downloads.
// It is a separate measurement: page loads by one browser, never "visitors", and never added to a capacity figure.
//
// Load: 22 page loads in all (three pages, each three cold, one priming load and one warm reload at 1440 x 900 and one
// cold at 390 x 844, then four cold /register loads at once; the priming loads are not recorded), each capped at 30 s, the whole step capped at 5 minutes. It starts only inside
// the approved start window and the load envelope, checks production health and release first, and stops at the first
// document that is not 200.
import { mkdir, writeFile } from 'node:fs/promises'
import { validateWindow, validateEnvelope, checkHealth } from './capacity-guards.mjs'

const BASE = 'https://marque.trade'
const out = process.env.CAPACITY_OUT ?? 'capacity-browser'
const release = process.env.EXPECTED_RELEASE
const notBefore = process.env.NOT_BEFORE
const dryRun = process.env.DRY_RUN === 'true'
export const PAGES = ['/register', '/positions', '/quest']
const STEP_MS = 5 * 60_000

/**
 * A reason to stop all load: production unhealthy, another release, a page that is not 200 or any 5xx. Only this
 * fails the job (so the k6 stages do not start). Anything else is this script's own measurement error: recorded,
 * and the stages still run.
 */
export class SafetyStop extends Error {}

const plan = `Browser page loads: ${PAGES.join(', ')}; 3 cold + 1 warm at 1440x900 and 1 cold at 390x844 each, then 4 cold /register at once (22 loads, 3 priming loads not recorded); 30 s per load, 5 min in all; stop at the first non-200 document.`

/** Runs in the page after load: navigation timings, LCP, bytes by kind, and pictures that did not load. */
function readPage() {
  const nav = performance.getEntriesByType('navigation')[0]
  const res = performance.getEntriesByType('resource')
  const kinds = {}
  for (const r of res) {
    const k = r.initiatorType === 'img' || /\/img\//.test(r.name) ? 'img' : r.initiatorType
    kinds[k] = kinds[k] ?? { count: 0, bytes: 0 }
    kinds[k].count++
    kinds[k].bytes += r.transferSize || 0
  }
  const imgs = [...document.images]
  const wall = [...document.querySelectorAll('section[aria-labelledby="horizon-title"] img')]
  return {
    ttfbMs: nav ? nav.responseStart : null,
    domContentLoadedMs: nav ? nav.domContentLoadedEventEnd : null,
    loadMs: nav ? nav.loadEventEnd : null,
    lcpMs: typeof globalThis.__marqueLcp === 'number' ? globalThis.__marqueLcp : null,
    documentBytes: nav ? nav.transferSize : null,
    transferBytes: (nav ? nav.transferSize : 0) + res.reduce((s, r) => s + (r.transferSize || 0), 0),
    byKind: kinds,
    images: imgs.length,
    imagesNotLoaded: imgs.filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src')).length,
    wallImages: wall.length,
    wallImagesNotLoaded: wall.filter((i) => i.complete && i.naturalWidth === 0).length,
  }
}

async function main() {
  await mkdir(out, { recursive: true })
  const result = { plan, release, notBefore, dryRun, loads: [], startedAt: new Date().toISOString() }
  const save = () => writeFile(`${out}/browser.json`, JSON.stringify(result, null, 2) + '\n')
  if (dryRun) { result.note = 'No HTTP requests made.'; await save(); console.log(plan); return }
  try {
    validateWindow(release, notBefore)
    validateEnvelope(notBefore)
    const health = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
    if (!health.ok) throw new Error(`Health HTTP ${health.status}`)
    checkHealth(await health.json(), release)
  } catch (error) {
    result.failure = error.message; result.safetyStop = true; result.endedAt = new Date().toISOString(); await save()
    throw new SafetyStop(error.message)
  }
  let browser
  try {
    const { chromium } = await import('playwright')
    browser = await chromium.launch()
  } catch (error) {
    result.failure = `measurement error, no page loaded: ${error.message}`; result.safetyStop = false; result.endedAt = new Date().toISOString(); await save()
    console.error(result.failure)
    return
  }
  const deadline = Date.now() + STEP_MS
  const load = async (path, viewport, label, context = null) => {
    if (Date.now() > deadline) throw new Error('Browser step time cap reached')
    const own = context === null
    const ctx = context ?? await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 500 ? 2 : 1 })
    const page = await ctx.newPage()
    let errors = 0, failed204 = 0, http5xx = 0
    page.on('console', (m) => { if (m.type() === 'error') errors++ })
    page.on('response', (r) => { if (r.status() === 204 && /\/img\//.test(r.url())) failed204++; if (r.status() >= 500) http5xx++ })
    // LCP is only reported to an observer, never by getEntriesByType: keep the latest candidate on the page.
    await page.addInitScript(() => {
      new globalThis.PerformanceObserver((list) => { const e = list.getEntries().at(-1); if (e) globalThis.__marqueLcp = e.startTime })
        .observe({ type: 'largest-contentful-paint', buffered: true })
    })
    const t0 = Date.now()
    const response = await page.goto(`${BASE}${path}`, { waitUntil: 'load', timeout: 30_000 })
    const status = response ? response.status() : 0
    await page.waitForTimeout(2000) // lazy pictures in view and late layout settle
    const m = await page.evaluate(readPage)
    const row = { path, label, viewport: `${viewport.width}x${viewport.height}`, status, wallMs: Date.now() - t0, consoleErrors: errors, image204: failed204, http5xx, ...m }
    result.loads.push(row)
    await page.close()
    if (own) await ctx.close()
    if (status !== 200 || http5xx > 0) throw new SafetyStop(`${path} answered ${status} (${http5xx} responses 5xx); browser step stopped`)
    return row
  }
  try {
    const desktop = { width: 1440, height: 900 }, phone = { width: 390, height: 844 }
    for (const path of PAGES) {
      for (let i = 0; i < 3; i++) await load(path, desktop, `cold ${i + 1}`)
      const ctx = await browser.newContext({ viewport: desktop })
      await load(path, desktop, 'prime', ctx)
      result.loads.pop() // the priming load is the cold load above repeated; only the warm reload is kept
      await load(path, desktop, 'warm', ctx)
      await ctx.close()
      await load(path, phone, 'cold phone')
    }
    await Promise.all(Array.from({ length: 4 }, (_, i) => load('/register', desktop, `cold concurrent ${i + 1}`)))
    result.passed = true
  } catch (error) {
    result.failure = error.message
    result.safetyStop = error instanceof SafetyStop
    console.error(error.message)
    if (result.safetyStop) process.exitCode = 1
  } finally {
    result.endedAt = new Date().toISOString()
    await browser.close().catch(() => undefined)
    await save()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main().catch((error) => {
    // Before any page load: a safety stop fails the job; a measurement error (say Chromium would not start) does not.
    console.error(error.message)
    if (error instanceof SafetyStop) process.exitCode = 1
  })
}
