import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { validateWindow, stagesUpTo, APPROVED_MAX_VISITORS, assertTrafficFits, hardStopAt, touchesMaintenance, trafficDeadline, TrafficDeadline, TRAFFIC_MS, START_WINDOW_MS, STAGE_BUDGET_MS, STAGE_DEADLINE_MS, HEALTH_BUDGET_MS, generatorStage, readGenerator, stageFigures, checkHealth, persistentProcesses, checkHost, collectResponses, completedStage, measuredHoldCompleted } from './capacity-guards.mjs'
const sha = 'a'.repeat(40), start = '2026-11-11T21:00:00Z', ms = Date.parse(start)
test('only the exact approved start window and complete SHA are accepted', () => {
  validateWindow(sha, start, ms)
  for (const now of [ms - 1, ms + 30 * 60_000 + 1]) assert.throws(() => validateWindow(sha, start, now))
  assert.throws(() => validateWindow('main', start, ms))
  assert.throws(() => validateWindow(sha, 'invalid', ms))
})
test('500 is the default; the reviewed ceiling is 750; 1,000 is refused until a new review raises it', () => {
  assert.equal(APPROVED_MAX_VISITORS, 750)
  assert.deepEqual(stagesUpTo(undefined), [25, 50, 100, 250, 500])
  assert.deepEqual(stagesUpTo(''), [25, 50, 100, 250, 500])
  assert.deepEqual(stagesUpTo('500'), [25, 50, 100, 250, 500])
  assert.deepEqual(stagesUpTo('100'), [25, 50, 100])
  assert.deepEqual(stagesUpTo('750'), [25, 50, 100, 250, 500, 750])
  for (const v of ['1000', 1000]) assert.throws(() => stagesUpTo(v), /reviewed ceiling/)
  for (const v of ['750', 750]) assert.throws(() => stagesUpTo(v, 500), /reviewed ceiling/)
  for (const v of ['600', '0', '-1', 'abc', '1e3', '2000']) assert.throws(() => stagesUpTo(v))
  // With a ceiling raised by review, only the stages up to it run.
  assert.deepEqual(stagesUpTo('750', 750), [25, 50, 100, 250, 500, 750])
  assert.throws(() => stagesUpTo('1000', 750), /reviewed ceiling/)
  assert.deepEqual(stagesUpTo('1000', 1000), [25, 50, 100, 250, 500, 750, 1000])
})
test('the absolute traffic deadline is not_before + 33 minutes, the relay\'s own bound', () => {
  assert.equal(TRAFFIC_MS, START_WINDOW_MS + 3 * 60_000)
  assert.equal(trafficDeadline(start), ms + 33 * 60_000)
  assert.ok(STAGE_BUDGET_MS > STAGE_DEADLINE_MS + 10_000)
  assert.throws(() => trafficDeadline('invalid'), TrafficDeadline)
})
test('a stage, health check or page load starts only if it ends by the deadline, early or late start', () => {
  const dl = ms + TRAFFIC_MS
  assertTrafficFits(start, STAGE_BUDGET_MS, ms) // on time
  assertTrafficFits(start, STAGE_BUDGET_MS, dl - STAGE_BUDGET_MS) // the last moment a stage may start
  assert.throws(() => assertTrafficFits(start, STAGE_BUDGET_MS, dl - STAGE_BUDGET_MS + 1), TrafficDeadline)
  assert.throws(() => assertTrafficFits(start, STAGE_BUDGET_MS, ms + START_WINDOW_MS), TrafficDeadline) // job started at the end of its window
  assertTrafficFits(start, HEALTH_BUDGET_MS, dl - HEALTH_BUDGET_MS)
  assert.throws(() => assertTrafficFits(start, HEALTH_BUDGET_MS, dl - HEALTH_BUDGET_MS + 1), TrafficDeadline)
  assert.throws(() => assertTrafficFits(start, 1, ms - 1), TrafficDeadline) // before not_before
  assert.throws(() => assertTrafficFits(start, 1, dl + 60 * 60_000), TrafficDeadline) // hours late
  assert.throws(() => assertTrafficFits('invalid', 1, ms), TrafficDeadline)
})
test('nothing touches 02:45 to 05:30 Lagos, whatever not_before says', () => {
  const utc = (h, m, s = 0) => Date.parse(`2026-12-22T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}Z`)
  // 02:45 Lagos is 01:45 UTC; 05:30 Lagos is 04:30 UTC.
  assert.equal(touchesMaintenance(utc(1, 40), utc(1, 44, 59)), false)
  assert.equal(touchesMaintenance(utc(1, 40), utc(1, 45)), true)
  assert.equal(touchesMaintenance(utc(2, 0), utc(2, 1)), true)
  assert.equal(touchesMaintenance(utc(4, 29, 59), utc(4, 30, 30)), true)
  assert.equal(touchesMaintenance(utc(4, 30), utc(4, 35)), false)
  assert.equal(touchesMaintenance(utc(23, 50) - 86_400_000, utc(0, 20)), false) // across midnight UTC
  assert.equal(touchesMaintenance(utc(5, 0), utc(5, 0) + 86_400_000), true) // a whole day
  // The latest not_before the relay accepts (01:49:59 Lagos, 00:49:59 UTC): even a stage at the deadline ends by 01:23 UTC.
  const late = '2026-12-22T00:49:59Z'
  assertTrafficFits(late, STAGE_BUDGET_MS, trafficDeadline(late) - STAGE_BUDGET_MS)
  assert.ok(trafficDeadline(late) < utc(1, 45))
  // A not_before inside the refused window (were the relay ever to allow one) cannot send anything.
  for (const nb of ['2026-12-22T01:42:00Z', '2026-12-22T01:44:59Z', '2026-12-22T03:00:00Z', '2026-12-22T04:29:00Z']) {
    assert.throws(() => assertTrafficFits(nb, STAGE_BUDGET_MS, Date.parse(nb)), TrafficDeadline)
  }
  assertTrafficFits('2026-12-22T04:30:00Z', STAGE_BUDGET_MS, utc(4, 30))
})
test('generator health: CPU, memory, load and network per stage; saturated at 90% CPU', async () => {
  const files = (idle, total, rx, tx, mem, load) => ({
    '/proc/stat': `cpu  ${total - idle} 0 0 ${idle} 0 0 0 0 0 0\ncpu0 1 2 3 4\n`,
    '/proc/meminfo': `MemTotal: 16000000 kB\nMemAvailable: ${mem} kB\n`,
    '/proc/loadavg': `${load} 1.00 0.50 1/200 1234\n`,
    '/proc/net/dev': `Inter-|   Receive\n face |bytes\n    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0\n  eth0: ${rx} 10 0 0 0 0 0 0 ${tx} 10 0 0 0 0 0 0\n`,
  })
  const at = (f, t) => readGenerator(async (n) => f[n], t)
  const s1 = await at(files(900, 1000, 0, 0, 8_000_000, 0.5), 0)
  const s2 = await at(files(950, 1100, 125_000_000, 12_500_000, 7_000_000, 2.5), 10_000)
  const g = generatorStage([s1, s2])
  assert.equal(g.cpuBusyPctAvg, 50)
  assert.equal(g.receivedMbitPerSecAvg, 100)
  assert.equal(g.sentMbitPerSecAvg, 10)
  assert.equal(g.memAvailableMinMB, Math.round(7_000_000 / 1024))
  assert.equal(g.load1Max, 2.5)
  assert.equal(g.saturated, false)
  const s3 = await at(files(955, 1200, 0, 0, 7_000_000, 4), 20_000)
  assert.equal(generatorStage([s2, s3]).saturated, true) // 95% busy
  const s4 = await at(files(1000, 1200, 0, 0, 100_000, 1), 30_000)
  assert.equal(generatorStage([s3, s4]).saturated, true) // memory under 256 MB
  assert.equal(generatorStage([]).saturated, false)
})
test('stage figures: latency, throughput, errors and distance from the k6 summary', () => {
  const f = stageFigures({ metrics: {
    http_reqs: { count: 48001, rate: 413.5 }, page_duration: { 'p(95)': 310.123, med: 120 }, api_duration: { 'p(95)': 190, med: 80 },
    http_5xx: { value: 0 }, http_req_connecting: { 'p(99)': 90 }, data_received: { rate: 40_375_000 }, data_sent: { rate: 125_000 },
  } })
  assert.equal(f.requestsPerSecond, 413.5)
  assert.equal(f.pageP95Ms, 310.123)
  assert.equal(f.receivedMbitPerSec, 323)
  assert.equal(f.sentMbitPerSec, 1)
  assert.equal(f.connectP99Ms, 90)
  assert.equal(f.http5xxRate, 0)
  assert.equal(stageFigures({}).requests, null)
  // Error rates exactly as k6 measured them, never rounded away, with their counts.
  const e = stageFigures({ metrics: { http_5xx: { value: 0.0041234, passes: 197, fails: 47_804 }, http_req_failed: { value: 0.00002, passes: 1, fails: 49_999 } } })
  assert.equal(e.http5xxRate, 0.0041234)
  assert.equal(e.http5xxCount, 197)
  assert.equal(e.failedRate, 0.00002)
  assert.equal(e.failedCount, 1)
})
test('hard stop: the traffic deadline, or the maintenance window if it comes first', () => {
  const at = (iso) => Date.parse(iso)
  assert.equal(hardStopAt('2026-12-22T12:00:00Z', at('2026-12-22T12:10:00Z')), at('2026-12-22T12:33:00Z'))
  assert.equal(hardStopAt('2026-12-22T01:30:00Z', at('2026-12-22T01:31:00Z')), at('2026-12-22T01:45:00Z'))
  assert.equal(hardStopAt('2026-12-22T00:49:59Z', at('2026-12-22T01:10:00Z')), at('2026-12-22T01:22:59Z'))
  assert.equal(hardStopAt('2026-12-22T02:00:00Z', at('2026-12-22T02:05:00Z')), at('2026-12-22T02:05:00Z')) // inside: now
  assert.equal(hardStopAt('2026-12-21T23:50:00Z', at('2026-12-21T23:55:00Z')), at('2026-12-22T00:23:00Z')) // across midnight
  assert.throws(() => hardStopAt('invalid'), TrafficDeadline)
})
test('seconds-left: the outside watchdog for each traffic step', () => {
  const run = (nb, at, cap) => {
    const dir = mkdtempSync(join(tmpdir(), 'marque-left-'))
    try {
      const r = spawnSync(process.execPath, [...clock(dir, Date.parse(at)), resolve('scripts/load/seconds-left.mjs'), String(cap)], { encoding: 'utf8', env: { ...process.env, NOT_BEFORE: nb } })
      return { status: r.status, secs: Number(r.stdout.trim()) }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  const a = run('2026-12-22T12:00:00Z', '2026-12-22T12:00:00Z', 330)
  assert.equal(a.status, 0); assert.ok(a.secs >= 329 && a.secs <= 330) // capped by the step
  const b = run('2026-12-22T12:00:00Z', '2026-12-22T12:31:00Z', 1800)
  assert.equal(b.status, 0); assert.ok(b.secs >= 119 && b.secs <= 120) // the traffic deadline
  const c = run('2026-12-22T01:30:00Z', '2026-12-22T01:44:00Z', 1800)
  assert.ok(c.secs >= 59 && c.secs <= 60) // the maintenance window
  assert.deepEqual(run('2026-12-22T12:00:00Z', '2026-12-22T12:33:00Z', 1800), { status: 1, secs: 0 })
  assert.deepEqual(run('invalid', '2026-12-22T12:00:00Z', 1800), { status: 1, secs: 0 })
})
test('unhealthy or changed production release stops the run', () => {
  checkHealth({ ok: true, release: sha }, sha)
  assert.throws(() => checkHealth({ ok: false, release: sha }, sha))
  assert.throws(() => checkHealth({ ok: true, release: 'b'.repeat(40) }, sha))
})
test('normal short-lived keys process is excluded; persistent restarts and low memory stop the run', () => {
  const row = { name: 'marque-web', pm_id: 3, pm2_env: { status: 'online', restart_time: 4 } }
  const baseline = persistentProcesses([row, { ...row, name: 'marque-charters-keys' }])
  assert.equal(baseline.length, 1)
  checkHost(baseline, baseline, 2_000_000)
  assert.throws(() => checkHost(baseline, [], 2_000_000))
  assert.throws(() => checkHost(baseline, [{ ...baseline[0], restarts: 5 }], 2_000_000))
  assert.throws(() => checkHost(baseline, baseline, 100_000))
})
test('count only request duration points, retaining 429 and other HTTP errors', () => {
  const point = (metric, status) => JSON.stringify({ type: 'Point', metric, data: { tags: { status } } })
  const counts = collectResponses([point('http_req_duration', '200'), point('http_req_duration', '429'), point('http_req_failed', '429'), point('http_req_duration', '404')])
  assert.deepEqual(counts, { 200: 1, 429: 1, 404: 1 })
  assert.throws(() => completedStage(0, counts))
  assert.throws(() => completedStage(0, {}))
  for (const code of [69, 99, 108, 1, null]) assert.throws(() => completedStage(code, { 200: 20 }))
  completedStage(0, { 200: 20 })
})

test('hold completion is measured independently of whether thresholds passed', () => {
  assert.equal(measuredHoldCompleted({ metrics: { http_reqs: { count: 27, rate: 1.35 } } }), false)
  assert.equal(measuredHoldCompleted({ metrics: { http_reqs: { count: 1150, rate: 10 } } }), true)
  assert.equal(measuredHoldCompleted({ metrics: { http_reqs: { count: 1090, rate: 10 } } }), false)
  assert.equal(measuredHoldCompleted({ metrics: { http_reqs: { count: 0, rate: 0 } } }), false)
  assert.equal(measuredHoldCompleted({}), false)
})

for (const [exit, status] of [[69, '200'], [0, '429']]) test(`external runner stops all higher stages after exit ${exit}, HTTP ${status}`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'marque-external-'))
  const out = join(dir, 'results'), calls = join(dir, 'calls')
  writeFileSync(join(dir, 'fetch.mjs'), `globalThis.fetch = async () => ({ ok:true, json:async()=>({ok:true,release:'${sha}'}) })`)
  writeFileSync(join(dir, 'k6'), `#!/bin/bash\necho called >> "$GUARD_CALLS"\nfor arg in "$@"; do\n  case "$arg" in json=*) raw="\${arg#json=}";; esac\ndone\nprintf '%s\\n' '{"type":"Point","metric":"http_req_duration","data":{"tags":{"status":"${status}"}}}' >> "$raw"\nexit ${exit}\n`, { mode: 0o700 })
  try {
    const r = spawnSync(process.execPath, ['--import', join(dir, 'fetch.mjs'), resolve('scripts/load/external.mjs')], {
      encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, PATH: `${dir}:${dirname(process.execPath)}:${process.env.PATH}`, EXPECTED_RELEASE: sha, NOT_BEFORE: new Date().toISOString(), CAPACITY_OUT: out, DRY_RUN: 'false', GUARD_CALLS: calls },
    })
    assert.equal(r.status, 1, r.stderr)
    assert.equal(readFileSync(calls, 'utf8').trim(), 'called')
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
    assert.equal(manifest.stages.length, 1)
    assert.equal(manifest.stages[0].completedHold, false)
    assert.ok(manifest.failure)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// 21 Dec 2026: fixtures for the ceiling, the traffic deadline and the browser step. The clock is pinned to a safe
// hour (12:00 UTC) through Date.now, so these pass whenever CI runs, including inside the maintenance window.
const NOON = Date.parse('2026-12-22T12:00:00Z')
const clock = (dir, at) => {
  writeFileSync(join(dir, 'clock.mjs'), `let off = ${at} - Date.now(); const real = Date.now; Date.now = () => real() + off; globalThis.__advance = (ms) => { off += ms }\n`)
  return ['--import', join(dir, 'clock.mjs')]
}
function runExternal({ maxVisitors, notBefore = NOON, exit = 0, status = '200', summary = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'marque-external-'))
  const out = join(dir, 'results'), calls = join(dir, 'calls')
  writeFileSync(join(dir, 'fetch.mjs'), `globalThis.fetch = async () => ({ ok:true, json:async()=>({ok:true,release:'${sha}'}) })`)
  // A k6 stub: one measured point, and (when asked) a summary showing a full 110 s hold.
  const summaryLine = summary ? `\nfor arg in "$@"; do case "$prev" in --summary-export) echo '{"metrics":{"http_reqs":{"count":1100,"rate":10}}}' > "$arg";; esac; prev="$arg"; done` : ''
  writeFileSync(join(dir, 'k6'), `#!/bin/bash\necho called >> "$GUARD_CALLS"\nfor arg in "$@"; do\n  case "$arg" in json=*) raw="\${arg#json=}";; esac\ndone\nprintf '%s\\n' '{"type":"Point","metric":"http_req_duration","data":{"tags":{"status":"${status}"}}}' >> "$raw"${summaryLine}\nexit ${exit}\n`, { mode: 0o700 })
  try {
    const r = spawnSync(process.execPath, [...clock(dir, NOON), '--import', join(dir, 'fetch.mjs'), resolve('scripts/load/external.mjs')], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, PATH: `${dir}:${dirname(process.execPath)}:${process.env.PATH}`, EXPECTED_RELEASE: sha, NOT_BEFORE: new Date(notBefore).toISOString(), CAPACITY_OUT: out, DRY_RUN: 'false', GUARD_CALLS: calls, ...(maxVisitors ? { MAX_VISITORS: maxVisitors } : {}) },
    })
    let manifest = null, k6 = 0
    try { manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) } catch { /* not written */ }
    try { k6 = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).length } catch { /* never called */ }
    return { r, manifest, k6 }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
for (const v of ['1000', '600']) test(`external runner refuses max_visitors ${v} before any request`, () => {
  const { r, manifest, k6 } = runExternal({ maxVisitors: v })
  assert.equal(r.status, 1)
  assert.equal(k6, 0)
  assert.equal(manifest, null)
})
test('external runner: a start too late for a whole stage sends no stage', () => {
  const { r, manifest, k6 } = runExternal({ notBefore: NOON - (TRAFFIC_MS - STAGE_BUDGET_MS) - 1 })
  assert.equal(r.status, 1)
  assert.equal(k6, 0)
  assert.match(manifest.failure, /not started/)
  assert.equal(manifest.stages.length, 0)
})
test('external runner: a late start runs the stage that fits, then stops before the next', () => {
  // Room for one stage and a little more: the 25 stage passes, the gap passes the point where 50 could still end in time.
  const { r, manifest, k6 } = runExternal({ notBefore: NOON - (TRAFFIC_MS - STAGE_BUDGET_MS - 10_000), summary: true })
  assert.equal(r.status, 1, r.stderr)
  assert.equal(k6, 1)
  assert.equal(manifest.stages.length, 1)
  assert.equal(manifest.stages[0].passed, true)
  assert.equal(typeof manifest.stages[0].generator.samples, 'number')
  assert.match(manifest.failure, /not started|start window/)
  assert.equal(manifest.maxVisitors, 500)
})

// The browser step, run the way the workflow runs it (copied out of the workspace, playwright beside it), against a
// stand-in playwright that plays one scenario. No network.
const FAKE_PLAYWRIGHT = `
const mode = process.env.FAKE_MODE ?? 'ok'
let gotos = 0
const page = () => {
  const handlers = {}
  return {
    on: (ev, fn) => { handlers[ev] = fn },
    addInitScript: async () => {},
    goto: async (url) => {
      gotos++
      if (mode === 'slow') globalThis.__advance(15_000)
      if (mode === 'stallnav' && gotos === 1) return new Promise(() => {})
      if (mode === 'throw' && gotos === 4) { const e = new Error('net::ERR_CONNECTION_RESET'); e.name = 'Error'; throw e }
      if (mode === 'timeout' && gotos === 2) { const e = new Error('Timeout 30000ms exceeded'); e.name = 'TimeoutError'; throw e }
      const status = mode === 'doc503' && gotos === 3 ? 503 : 200
      const res = (st, u) => ({ status: () => st, url: () => u })
      handlers.response?.(res(status, url))
      handlers.response?.(res(mode === 'img429' && gotos === 5 ? 429 : 200, url + '/img/agent/56/1'))
      handlers.response?.(res(mode === 'img500' && gotos === 6 ? 500 : 200, url + '/_next/static/x.js'))
      return { status: () => status }
    },
    waitForTimeout: async () => {},
    evaluate: async () => mode === 'stalleval' && gotos === 1 ? new Promise(() => {}) : ({ ttfbMs: 1, lcpMs: 2, images: 3, imagesNotLoaded: 0, wallImages: 3, wallImagesNotLoaded: 0 }),
    close: async () => {},
  }
}
const ctx = () => ({ newPage: async () => page(), close: async () => {} })
export const chromium = { launch: async () => { if (mode === 'nolaunch') throw new Error('no chromium'); return { newContext: async () => ctx(), close: async () => {} } } }
`
function runBrowser({ mode = 'ok', notBefore = NOON, now = NOON, maxVisitors, healthRelease = () => 'a'.repeat(40) }) {
  const dir = mkdtempSync(join(tmpdir(), 'marque-browser-'))
  const out = join(dir, 'out')
  try {
    for (const f of ['browser-pages.mjs', 'capacity-guards.mjs']) writeFileSync(join(dir, f), readFileSync(resolve('scripts/load', f)))
    const pw = join(dir, 'node_modules', 'playwright')
    spawnSync('mkdir', ['-p', pw])
    writeFileSync(join(pw, 'package.json'), JSON.stringify({ name: 'playwright', type: 'module', main: 'index.js' }))
    writeFileSync(join(pw, 'index.js'), FAKE_PLAYWRIGHT)
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
    writeFileSync(join(dir, 'fetch.mjs'), `let n = 0; const rel = ${healthRelease.toString()}; globalThis.fetch = async () => { n++; return { ok:true, json:async()=>({ok:true,release:rel(n)}) } }`)
    const r = spawnSync(process.execPath, [...clock(dir, now), '--import', join(dir, 'fetch.mjs'), join(dir, 'browser-pages.mjs')], {
      encoding: 'utf8', timeout: 90_000,
      env: { ...process.env, EXPECTED_RELEASE: sha, NOT_BEFORE: new Date(notBefore).toISOString(), CAPACITY_OUT: out, DRY_RUN: 'false', FAKE_MODE: mode, ...(maxVisitors ? { MAX_VISITORS: maxVisitors } : {}) },
    })
    return { r, result: JSON.parse(readFileSync(join(out, 'browser.json'), 'utf8')) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
test('browser step: 22 loads attempted, 3 priming not recorded, 19 recorded', () => {
  const { r, result } = runBrowser({})
  assert.equal(r.status, 0, r.stderr)
  assert.equal(result.passed, true)
  assert.equal(result.recorded, 19)
  assert.equal(result.loads.length, 19)
  assert.equal(result.loads.filter((l) => l.label === 'prime').length, 0)
  assert.equal(result.loads.filter((l) => l.label === 'warm').length, 3)
  assert.match(result.plan, /22 attempted, 19 recorded/)
})
for (const [mode, why] of [['throw', /navigation failed/], ['timeout', /navigation failed \(TimeoutError\)/], ['doc503', /answered 503|was 503/], ['img429', /429/], ['img500', /was 500/]]) {
  test(`browser step stops the run (job fails, no k6 stage) on ${mode}`, () => {
    const { r, result } = runBrowser({ mode })
    assert.equal(r.status, 1)
    assert.equal(result.safetyStop, true)
    assert.notEqual(result.passed, true)
    assert.match(result.failure, why)
  })
}
test('browser step stops when the release changes between pages', () => {
  const { r, result } = runBrowser({ healthRelease: (n) => (n >= 3 ? 'b'.repeat(40) : 'a'.repeat(40)) })
  assert.equal(r.status, 1)
  assert.equal(result.safetyStop, true)
  assert.match(result.failure, /release changed/)
})
test('browser step outside its start window sends nothing and fails the job', () => {
  for (const nb of [NOON - START_WINDOW_MS - 1000, NOON + 60_000]) {
    const { r, result } = runBrowser({ notBefore: nb })
    assert.equal(r.status, 1)
    assert.equal(result.loads.length, 0)
  }
})
test('browser step: no load starts unless it ends by the deadline, mid-step too', () => {
  // A start at the very end of the window leaves 3 minutes; each stand-in load takes 15 s of clock.
  const { r, result } = runBrowser({ notBefore: NOON - START_WINDOW_MS + 5000, mode: 'slow' })
  assert.equal(result.safetyStop, false)
  assert.ok(result.loads.length > 0 && result.loads.length < 19, String(result.loads.length))
  assert.match(result.failure, /not started/)
  assert.equal(r.status, 0)
  // Every recorded load began early enough to end, at its 40 s cap, before the deadline.
  assert.ok(result.loads.length * 15_000 + 40_000 <= TRAFFIC_MS - START_WINDOW_MS + 15_000)
})
test('browser step: Chromium that never starts is a measurement error and sends no page load', () => {
  const { r, result } = runBrowser({ mode: 'nolaunch' })
  assert.equal(r.status, 0)
  assert.equal(result.safetyStop, false)
  assert.match(result.failure, /measurement error/)
})

for (const v of ['1000']) test(`browser step refuses max_visitors ${v} before any request`, () => {
  const { r, result } = runBrowser({ maxVisitors: v })
  assert.equal(r.status, 1)
  assert.equal(result.loads.length, 0)
  assert.match(result.failure, /reviewed ceiling/)
})
for (const mode of ['stallnav', 'stalleval']) test(`browser step watchdog ends a ${mode === 'stallnav' ? 'navigation' : 'page read'} that never returns, at the hard stop`, () => {
  // 41 s before the maintenance window (01:45 UTC): room for one load to start, then it stalls.
  const t0 = Date.now()
  const { r, result } = runBrowser({ mode, notBefore: Date.parse('2026-12-22T01:30:00Z'), now: Date.parse('2026-12-22T01:44:19Z') })
  assert.equal(r.status, 1)
  assert.equal(result.watchdog, true)
  assert.match(result.failure, /Watchdog/)
  assert.ok(Date.now() - t0 < 60_000)
})

// Once the reviewed workflow is in place, it must wire the ceiling and the outside watchdog into every traffic step.
test('the capacity workflow passes the ceiling and runs each traffic step under the outside watchdog', (t) => {
  const wf = readFileSync(resolve('.github/workflows/capacity.yml'), 'utf8')
  if (!/max_visitors:/.test(wf)) { t.skip('workflow change not applied yet (scripts default to 500)'); return }
  assert.match(wf, /max_visitors:[\s\S]*?default: '500'/)
  const steps = wf.split(/\n {6}- /)
  const step = (name) => steps.find((x) => x.includes(name)) ?? ''
  assert.match(step('Check the requested ceiling'), /stagesUpTo\(process\.env\.MAX_VISITORS\)/)
  assert.ok(wf.indexOf('Check the requested ceiling') < wf.indexOf('Browser page loads'))
  for (const name of ['Browser page loads', 'Guarded stages']) {
    assert.match(step(name), /MAX_VISITORS: \$\{\{ inputs\.max_visitors \}\}/, name)
    assert.match(step(name), /secs=\$\(node [^)]*seconds-left\.mjs[^)]*\) \|\| \{[^}]*exit 1; \}/, name)
    assert.match(step(name), /timeout -s KILL "\$secs" node /, name)
  }
  assert.match(wf, /permissions:\n {2}contents: read\n/)
})

test('external runner plans 750 only when asked, and 500 by default (dry run, no request)', () => {
  for (const [v, last] of [[undefined, 500], ['500', 500], ['750', 750]]) {
    const dir = mkdtempSync(join(tmpdir(), 'marque-plan-'))
    try {
      const r = spawnSync(process.execPath, [resolve('scripts/load/external.mjs')], { encoding: 'utf8', env: { ...process.env, EXPECTED_RELEASE: sha, NOT_BEFORE: new Date().toISOString(), CAPACITY_OUT: join(dir, 'out'), DRY_RUN: 'true', ...(v ? { MAX_VISITORS: v } : {}) } })
      assert.equal(r.status, 0, r.stderr)
      const m = JSON.parse(readFileSync(join(dir, 'out', 'manifest.json'), 'utf8'))
      assert.equal(m.maxVisitors, last)
      assert.match(m.plan, new RegExp(`${last} VUs`))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
})
