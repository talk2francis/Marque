// Shared by the external generator, host supervisor and traffic-free regression tests.
import { readFile } from 'node:fs/promises'
export function validateWindow(release, notBefore, now = Date.now()) {
  if (!/^[a-f0-9]{40}$/.test(release ?? '')) throw new Error('Expected a complete release SHA')
  const start = Date.parse(notBefore)
  if (!Number.isFinite(start) || now < start || now > start + 30 * 60_000) throw new Error('Outside the approved 30-minute start window')
}

/**
 * Stages and their reviewed ceiling (21 Dec 2026). STAGES lists every stage the workload knows; a run goes up to
 * max_visitors, which defaults to 500. APPROVED_MAX_VISITORS is the highest stage review has approved: it changes
 * only in a pull request Francis merges, and the relay (which rebuilds every dispatch from checked fields) has its own
 * ceiling, so both have to be raised, separately, before 750 or 1,000 can run. Anything else is refused before any
 * request is sent.
 */
export const STAGES = [25, 50, 100, 250, 500, 750, 1000]
export const DEFAULT_MAX_VISITORS = 500
// 750 by the 750-visitor authorisation (21 Dec 2026, reviewed with the relay change that allows the same). 1,000 only
// after a 750 stage has passed every check, by a new reviewed change here and in the relay.
export const APPROVED_MAX_VISITORS = 750
export function stagesUpTo(maxVisitors, approved = APPROVED_MAX_VISITORS) {
  const max = maxVisitors === undefined || maxVisitors === '' ? DEFAULT_MAX_VISITORS : Number(maxVisitors)
  if (!STAGES.includes(max)) throw new Error(`max_visitors must be one of ${STAGES.join(', ')}`)
  if (max > approved) throw new Error(`max_visitors ${max} is above the reviewed ceiling of ${approved}; no request sent`)
  return STAGES.filter((v) => v <= max)
}

/**
 * The absolute traffic deadline (21 Dec 2026). The relay accepts a not_before outside 01:50 to 05:30 Lagos and
 * relies on load ending by not_before + 33 minutes (its own comment: a start window of 30 minutes, then one stage
 * killed by 180 s plus 10 s). Every request this test makes, a health check, a browser page load or a k6 stage
 * including its shutdown grace, must fit before that deadline, and must not reach the maintenance window 02:45 to
 * 05:30 Lagos (01:45 to 04:30 UTC) either: a second check that holds even if the relay's start window changed.
 * Anything that would not fit is not started; a k6 stage still running at the deadline is killed.
 */
export const START_WINDOW_MS = 30 * 60_000
export const TRAFFIC_MS = 33 * 60_000
export const STAGE_DEADLINE_MS = 180_000
export const STAGE_POLL_MS = 5_000
export const KILL_GRACE_MS = 10_000
/** The longest a k6 stage can send traffic: its deadline, one poll late, then the grace before SIGKILL. */
export const STAGE_BUDGET_MS = STAGE_DEADLINE_MS + STAGE_POLL_MS + KILL_GRACE_MS
export const STAGE_GAP_MS = 20_000
export const HEALTH_BUDGET_MS = 8_000
const MAINTENANCE_UTC = [1 * 60 + 45, 4 * 60 + 30] // 02:45 to 05:30 Lagos (UTC+1, no daylight saving)
export class TrafficDeadline extends Error {}
export function trafficDeadline(notBefore) {
  const start = Date.parse(notBefore)
  if (!Number.isFinite(start)) throw new TrafficDeadline('No approved start time')
  return start + TRAFFIC_MS
}
/** True when [from, to] touches the maintenance window on any day. */
export function touchesMaintenance(from, to) {
  if (!(to >= from)) return true
  if (to - from >= 24 * 3600_000) return true
  const day = 24 * 3600_000
  for (let d = Math.floor(from / day) * day - day; d <= to; d += day) {
    const a = d + MAINTENANCE_UTC[0] * 60_000, b = d + MAINTENANCE_UTC[1] * 60_000
    if (from < b && to >= a) return true
  }
  return false
}
/**
 * The moment every request must have ended: the traffic deadline, or the next start of the maintenance window if that
 * comes first. Watchdogs kill k6 and the browser here, whatever the code they guard is doing.
 */
export function hardStopAt(notBefore, now = Date.now()) {
  const deadline = trafficDeadline(notBefore)
  const day = 24 * 3600_000
  let next = Math.floor(now / day) * day + MAINTENANCE_UTC[0] * 60_000
  if (next <= now && now < Math.floor(now / day) * day + MAINTENANCE_UTC[1] * 60_000) return now // inside it: stop now
  if (next <= now) next += day
  return Math.min(deadline, next)
}
/** Throws TrafficDeadline unless something sending traffic for at most needMs, started now, ends in time. */
export function assertTrafficFits(notBefore, needMs, now = Date.now()) {
  const deadline = trafficDeadline(notBefore)
  if (now < Date.parse(notBefore)) throw new TrafficDeadline('Before the approved start time; no request sent')
  if (now + needMs > deadline) throw new TrafficDeadline(`Would send traffic after not_before + ${TRAFFIC_MS / 60_000} minutes; not started`)
  if (touchesMaintenance(now, now + needMs)) throw new TrafficDeadline('Would send traffic inside the 02:45 to 05:30 Lagos maintenance window; not started')
  return deadline
}

export function checkHealth(health, release) {
  if (health.ok !== true || health.release !== release) throw new Error('Production health or release changed')
}

export function persistentProcesses(rows) {
  return rows.filter(p => p.name.startsWith('marque-') && p.name !== 'marque-charters-keys' && p.pm2_env.status === 'online')
    .map(p => ({ id: p.pm_id, name: p.name, restarts: p.pm2_env.restart_time ?? 0 }))
}

export function checkHost(baseline, current, availableKB) {
  if (availableKB < 1_048_576) throw new Error('Available host memory below 1 GiB')
  for (const old of baseline) {
    const next = current.find(p => p.id === old.id && p.name === old.name)
    if (!next || next.restarts !== old.restarts) throw new Error(`Persistent process changed: ${old.name}/${old.id}`)
  }
}

export function collectResponses(lines, counts = {}) {
  for (const line of lines) {
    if (!line.trim()) continue
    const point = JSON.parse(line)
    if (point.type !== 'Point' || point.metric !== 'http_req_duration') continue
    const status = String(point.data.tags.status)
    counts[status] = (counts[status] ?? 0) + 1
  }
  return counts
}

export function completedStage(exitCode, counts) {
  if (exitCode !== 0) throw new Error(`k6 exited ${exitCode}; no higher stage may start`)
  if (!Object.values(counts).some(n => n > 0)) throw new Error('No request measurements')
  if (Object.keys(counts).some(status => Number(status) >= 400 || Number(status) === 0)) throw new Error('HTTP errors prevent a capacity pass')
}

/** k6 counter rates use the measured engine duration, excluding wrapper/setup time. */
export function measuredHoldCompleted(summary) {
  const requests = summary?.metrics?.http_reqs
  const seconds = requests?.rate > 0 && requests?.count >= 0 ? requests.count / requests.rate : null
  return seconds !== null && Number.isFinite(seconds) && seconds >= 110 // 20s ramp plus the 90s hold
}

/**
 * Generator health (21 Dec 2026): the runner's own CPU, memory, load and network counters, read from /proc every poll
 * of a stage. Numbers only; nothing about production.
 */
export async function readGenerator(read = (f) => readFile(f, 'utf8'), now = Date.now()) {
  const [stat, mem, load, net] = await Promise.all(['/proc/stat', '/proc/meminfo', '/proc/loadavg', '/proc/net/dev'].map((f) => read(f)))
  const cpu = stat.split('\n')[0].trim().split(/\s+/).slice(1).map(Number)
  const idle = (cpu[3] ?? 0) + (cpu[4] ?? 0)
  let rx = 0, tx = 0
  for (const line of net.split('\n').slice(2)) {
    const [name, rest] = line.split(':')
    if (!rest || name.trim() === 'lo') continue
    const f = rest.trim().split(/\s+/).map(Number)
    rx += f[0] ?? 0; tx += f[8] ?? 0
  }
  return {
    at: now, cpuTotal: cpu.reduce((a, b) => a + b, 0), cpuIdle: idle,
    memAvailableKB: Number(/^MemAvailable:\s+(\d+)/m.exec(mem)?.[1] ?? 0),
    load1: Number(load.split(/\s+/)[0]), rxBytes: rx, txBytes: tx,
  }
}

export const GENERATOR_BUSY_PCT = 90
export const GENERATOR_MIN_MEMORY_KB = 262_144
/** One stage's generator figures from its samples; saturated when CPU averaged 90% or more, or memory ran low. */
export function generatorStage(samples) {
  const busy = [], rx = [], tx = []
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i], dt = (b.at - a.at) / 1000
    const total = b.cpuTotal - a.cpuTotal
    if (total > 0) busy.push(100 * (1 - (b.cpuIdle - a.cpuIdle) / total))
    if (dt > 0) { rx.push((b.rxBytes - a.rxBytes) * 8 / 1e6 / dt); tx.push((b.txBytes - a.txBytes) * 8 / 1e6 / dt) }
  }
  const avg = (xs) => xs.length ? Math.round(10 * xs.reduce((s, x) => s + x, 0) / xs.length) / 10 : null
  const max = (xs) => xs.length ? Math.round(10 * Math.max(...xs)) / 10 : null
  const mem = samples.map((s) => s.memAvailableKB).filter((x) => x > 0)
  const out = {
    samples: samples.length,
    cpuBusyPctAvg: avg(busy), cpuBusyPctMax: max(busy),
    memAvailableMinMB: mem.length ? Math.round(Math.min(...mem) / 1024) : null,
    load1Max: samples.length ? Math.max(...samples.map((s) => s.load1)) : null,
    receivedMbitPerSecAvg: avg(rx), receivedMbitPerSecMax: max(rx), sentMbitPerSecAvg: avg(tx),
  }
  out.saturated = (out.cpuBusyPctAvg ?? 0) >= GENERATOR_BUSY_PCT || (mem.length > 0 && Math.min(...mem) < GENERATOR_MIN_MEMORY_KB)
  return out
}

/**
 * The stage's latency, throughput and error figures from k6's summary, as k6 measured them: nothing is rounded, so a
 * 5xx rate of 0.004 stays 0.004 (milliseconds, Mbit/s, rates as fractions). Error counts come with the rates.
 */
export function stageFigures(summary) {
  const m = summary?.metrics ?? {}
  const g = (k, f) => (typeof m[k]?.[f] === 'number' ? m[k][f] : null)
  const mbit = (k) => (typeof m[k]?.rate === 'number' ? m[k].rate * 8 / 1e6 : null)
  return {
    requests: g('http_reqs', 'count'), requestsPerSecond: g('http_reqs', 'rate'),
    pageP95Ms: g('page_duration', 'p(95)'), pageMedMs: g('page_duration', 'med'),
    apiP95Ms: g('api_duration', 'p(95)'), apiMedMs: g('api_duration', 'med'),
    http5xxRate: g('http_5xx', 'value') ?? g('http_5xx', 'rate'), http5xxCount: g('http_5xx', 'passes'),
    failedRate: g('http_req_failed', 'value') ?? g('http_req_failed', 'rate'), failedCount: g('http_req_failed', 'passes'),
    connectP99Ms: g('http_req_connecting', 'p(99)'),
    receivedMbitPerSec: mbit('data_received'), sentMbitPerSec: mbit('data_sent'),
  }
}
