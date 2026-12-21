// Shared by the external generator, host supervisor and traffic-free regression tests.
export function validateWindow(release, notBefore, now = Date.now()) {
  if (!/^[a-f0-9]{40}$/.test(release ?? '')) throw new Error('Expected a complete release SHA')
  const start = Date.parse(notBefore)
  if (!Number.isFinite(start) || now < start || now > start + 30 * 60_000) throw new Error('Outside the approved 30-minute start window')
}

/**
 * The load envelope (21 Dec 2026, stages to 1,000): the relay refuses a not_before from 01:50 to 05:30 Lagos and the
 * run may start up to 30 minutes after it, so a stage may begin only if it ends, at its own deadline plus the pause
 * after it, within ENVELOPE_MS of not_before. With not_before at 01:49 Lagos that is 02:44, before the 02:45 window,
 * however late GitHub starts the job. The job's 30-minute timeout is a second bound.
 */
export const STAGE_DEADLINE_MS = 180_000
export const STAGE_GAP_MS = 20_000
export const ENVELOPE_MS = 55 * 60_000
export function validateEnvelope(notBefore, now = Date.now()) {
  const start = Date.parse(notBefore)
  if (!Number.isFinite(start) || now + STAGE_DEADLINE_MS + STAGE_GAP_MS > start + ENVELOPE_MS) throw new Error('A further stage could run past the load envelope; no higher stage may start')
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
