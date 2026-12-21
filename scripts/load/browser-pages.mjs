// Browser page loads (21 Dec 2026, proposed for review). The read mix (read-mix.js) never requests the redesigned
// marketplace or Positions pages, and k6 fetches no images, scripts or fonts. This step loads those pages in a real
// headless Chromium the way a visitor does, before the k6 stages, and records what a visitor waits for and downloads.
// It is a separate measurement: page loads by one browser, never "visitors", never concurrent visitors, and never
// added to or compared with a k6 capacity figure.
//
// Load: 22 page loads attempted. Per page, at 1440 x 900: three cold loads, one priming load and one warm reload in
// the same browser context; at 390 x 844: one cold load. Then four cold /register loads at once. The three priming
// loads are not recorded, so 19 loads are recorded when all complete. Each load is capped at 30 s and the whole step
// at 5 minutes.
//
// Safety: nothing starts outside the approved start window, and no load starts unless it ends before the absolute
// traffic deadline and outside the maintenance window (assertTrafficFits). Production health and release are checked
// before the step and before each page. The step stops at once, closing the browser so loads in flight end too, and
// fails the job so no k6 stage starts, on: a document that is not 200, any response 429 or 5xx (pictures, scripts and
// data included), a navigation that throws (timeout, connection reset, anything), or a health or release change.
// Only a Chromium that will not start (no request sent) is a measurement error that lets the stages run.
import { mkdir, writeFile } from 'node:fs/promises'
import { validateWindow, checkHealth, assertTrafficFits, hardStopAt, stagesUpTo, TrafficDeadline, HEALTH_BUDGET_MS } from './capacity-guards.mjs'

const BASE = 'https://marque.trade'
const out = process.env.CAPACITY_OUT ?? 'capacity-browser'
const release = process.env.EXPECTED_RELEASE
const notBefore = process.env.NOT_BEFORE
const dryRun = process.env.DRY_RUN === 'true'
export const PAGES = ['/register', '/positions', '/quest']
const STEP_MS = 5 * 60_000
const NAV_MS = 30_000
const SETTLE_MS = 2_000
/** The longest one load can send traffic: navigation cap, settle time, and margin for reading the page. */
export const LOAD_BUDGET_MS = NAV_MS + SETTLE_MS + 8_000

/**
 * A reason to stop all load: production unhealthy, another release, a document that is not 200, any 429 or 5xx, or a
 * navigation that threw. It fails the job, so the k6 stages do not start. Only two outcomes let the stages run: the
 * time bounds were reached (TrafficDeadline, so no further load was started) or Chromium never started.
 */
export class SafetyStop extends Error {}

export const plan = `Browser page loads: ${PAGES.join(', ')}; per page 3 cold, 1 priming (not recorded) and 1 warm at 1440x900 and 1 cold at 390x844, then 4 cold /register at once: 22 attempted, 19 recorded when all complete; 30 s per load, 5 min in all; stop on a non-200 document, any 429 or 5xx, a navigation error, or a health or release change.`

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
  // The requested ceiling is checked here too, before any request: a run asking for more than review approved sends
  // nothing at all, browser loads included.
  try { result.maxVisitors = stagesUpTo(process.env.MAX_VISITORS).at(-1) } catch (error) {
    result.failure = error.message; result.safetyStop = false; result.endedAt = new Date().toISOString(); await save()
    console.error(error.message); process.exitCode = 1; return
  }
  if (dryRun) { result.note = 'No HTTP requests made.'; await save(); console.log(plan); return }
  const health = async () => {
    assertTrafficFits(notBefore, HEALTH_BUDGET_MS)
    const response = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(HEALTH_BUDGET_MS), cache: 'no-store' })
    if (!response.ok) throw new SafetyStop(`Health HTTP ${response.status}`)
    try { checkHealth(await response.json(), release) } catch (error) { throw new SafetyStop(error.message) }
  }
  try {
    validateWindow(release, notBefore)
    await health()
  } catch (error) {
    // Nothing was sent. Outside the start window or the deadline is not a safety stop, but the job fails all the same.
    result.failure = error.message; result.safetyStop = error instanceof SafetyStop; result.endedAt = new Date().toISOString(); await save()
    console.error(error.message)
    process.exitCode = 1
    return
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
  const stepEnds = Date.now() + STEP_MS
  let stopped = null // the first safety stop; every load after it refuses to start
  // The step's own watchdog, independent of any load's progress: at the hard stop (traffic deadline or maintenance
  // window) or the step cap, whichever is first, the browser is closed (ending every navigation and page read in
  // flight) and, if closing stalls, the process exits, which ends Chromium through its control pipe. The workflow's
  // `timeout -s KILL` is a second watchdog outside Node.
  let watchdogFired = false
  const watchdog = setTimeout(() => {
    watchdogFired = true
    result.watchdog = true
    result.failure = 'Watchdog: hard stop or step cap reached with a load in flight; browser closed'
    result.endedAt = new Date().toISOString()
    const exit = setTimeout(() => process.exit(1), 3000); exit.unref()
    browser.close().catch(() => undefined).finally(() => save().catch(() => undefined).finally(() => process.exit(1)))
  }, Math.max(0, Math.min(hardStopAt(notBefore), stepEnds) - Date.now()))
  const stop = (reason) => {
    if (!stopped) { stopped = new SafetyStop(reason); browser.close().catch(() => undefined) }
    return stopped
  }
  const load = async (path, viewport, label, context = null) => {
    if (stopped) throw stopped
    if (Date.now() + LOAD_BUDGET_MS > stepEnds) throw new TrafficDeadline('Browser step time cap reached')
    assertTrafficFits(notBefore, LOAD_BUDGET_MS)
    const own = context === null
    const ctx = context ?? await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 500 ? 2 : 1 })
    const page = await ctx.newPage()
    let errors = 0, failed204 = 0, http5xx = 0, http429 = 0
    page.on('console', (m) => { if (m.type() === 'error') errors++ })
    page.on('response', (r) => {
      const st = r.status()
      if (st === 204 && /\/img\//.test(r.url())) failed204++
      if (st === 429) { http429++; stop(`${path}: a response was 429 (rate limited); browser step stopped`) }
      if (st >= 500) { http5xx++; stop(`${path}: a response was ${st}; browser step stopped`) }
    })
    // LCP is only reported to an observer, never by getEntriesByType: keep the latest candidate on the page.
    await page.addInitScript(() => {
      new globalThis.PerformanceObserver((list) => { const e = list.getEntries().at(-1); if (e) globalThis.__marqueLcp = e.startTime })
        .observe({ type: 'largest-contentful-paint', buffered: true })
    })
    const t0 = Date.now()
    let response
    try {
      response = await page.goto(`${BASE}${path}`, { waitUntil: 'load', timeout: NAV_MS })
      await page.waitForTimeout(SETTLE_MS) // lazy pictures in view and late layout settle
    } catch (error) {
      throw stopped ?? stop(`${path} (${label}): navigation failed (${error.name}); browser step stopped`)
    }
    if (stopped) throw stopped
    const status = response ? response.status() : 0
    if (status !== 200) throw stop(`${path} answered ${status}; browser step stopped`)
    let m
    try { m = await page.evaluate(readPage) } catch (error) { throw stopped ?? stop(`${path} (${label}): page could not be read (${error.name}); browser step stopped`) }
    const row = { path, label, viewport: `${viewport.width}x${viewport.height}`, status, wallMs: Date.now() - t0, consoleErrors: errors, image204: failed204, http5xx, http429, ...m }
    result.loads.push(row)
    await page.close()
    if (own) await ctx.close()
    return row
  }
  try {
    const desktop = { width: 1440, height: 900 }, phone = { width: 390, height: 844 }
    for (const path of PAGES) {
      await health()
      for (let i = 0; i < 3; i++) await load(path, desktop, `cold ${i + 1}`)
      const ctx = await browser.newContext({ viewport: desktop })
      await load(path, desktop, 'prime', ctx)
      result.loads.pop() // the priming load is the cold load above repeated; only the warm reload is kept
      await load(path, desktop, 'warm', ctx)
      await ctx.close()
      await load(path, phone, 'cold phone')
    }
    await health()
    const together = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => load('/register', desktop, `cold concurrent ${i + 1}`)))
    const failed = together.find((t) => t.status === 'rejected')
    if (failed) throw stopped ?? failed.reason
    result.recorded = result.loads.length
    result.passed = true
  } catch (error) {
    const reason = stopped ?? error
    result.failure = reason.message
    result.recorded = result.loads.length
    // A deadline or time cap only means no further load was started; anything else stops the whole run.
    result.safetyStop = !(reason instanceof TrafficDeadline)
    console.error(reason.message)
    if (result.safetyStop) process.exitCode = 1
  } finally {
    clearTimeout(watchdog)
    if (!watchdogFired) {
      result.endedAt = new Date().toISOString()
      await browser.close().catch(() => undefined)
      await save()
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main().catch((error) => {
    // Any error outside the handled paths fails the job, so no k6 stage starts.
    console.error(error.message)
    process.exitCode = 1
  })
}
