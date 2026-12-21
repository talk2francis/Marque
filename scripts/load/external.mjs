// No VPS credentials. The November workload is unchanged; this adds admission and release guards.
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, writeFile, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { validateWindow, checkHealth, collectResponses, completedStage, measuredHoldCompleted, stagesUpTo, assertTrafficFits, trafficDeadline, hardStopAt, readGenerator, generatorStage, stageFigures, STAGE_DEADLINE_MS, STAGE_BUDGET_MS, STAGE_GAP_MS, STAGE_POLL_MS, KILL_GRACE_MS, HEALTH_BUDGET_MS } from './capacity-guards.mjs'

const out = process.env.CAPACITY_OUT ?? 'capacity-results'
const release = process.env.EXPECTED_RELEASE
const notBefore = process.env.NOT_BEFORE
const dryRun = process.env.DRY_RUN === 'true'
const workload = 'scripts/load/read-mix.js'
// 17 Dec 2026: a 500-visitor stage after 250, for the larger production server (8 Dec). 250 visitors produced about
// 145 to 164 requests a second in earlier runs, so 250 was the ceiling of what this test could show, not of the site.
// Same workload, targets and stop rules; it starts only if 250 passed.
// 21 Dec 2026 (proposed for review): stages of 750 and 1,000 after 500, on the same workload, thresholds and stop
// rules, so the first five stages stay directly comparable with every earlier run. A run goes up to max_visitors
// (default 500) and never above the reviewed ceiling in capacity-guards.mjs; each stage starts only if the one before
// it passed and it fits before the absolute traffic deadline (assertTrafficFits).
const STAGES = stagesUpTo(process.env.MAX_VISITORS)
const manifest = {
  startedAt: new Date().toISOString(), release, notBefore, dryRun,
  generator: 'GitHub Actions ubuntu-latest; one external source IP',
  generatorRevision: process.env.GITHUB_SHA ?? null,
  workloadSHA256: createHash('sha256').update(await readFile(workload)).digest('hex'),
  maxVisitors: STAGES.at(-1),
  trafficDeadline: Number.isFinite(Date.parse(notBefore)) ? new Date(trafficDeadline(notBefore)).toISOString() : null,
  stages: [],
}
await mkdir(out, { recursive: false }) // Never overwrite a prior observation.
const save = () => writeFile(`${out}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n')
await save()
if (dryRun) {
  manifest.plan = `No HTTP requests made. Planned ${STAGES.join(', ')} VUs; 20s ramp, 90s hold, 5s down, 20s between; stop on first failure; no traffic after ${manifest.trafficDeadline}.`
  await save()
  console.log(manifest.plan)
} else {
  const health = async () => {
    assertTrafficFits(notBefore, HEALTH_BUDGET_MS)
    const response = await fetch('https://marque.trade/api/health', { signal: AbortSignal.timeout(8000), cache: 'no-store' })
    if (!response.ok) throw new Error(`Health HTTP ${response.status}`)
    checkHealth(await response.json(), release)
  }
  let child
  const terminate = () => { if (child && child.exitCode === null) child.kill('SIGINT') }
  // The run's own watchdog: at the hard stop (the traffic deadline, or the maintenance window if sooner) k6 is killed
  // and the run ends, whatever the loop below is waiting on. The workflow's `timeout -s KILL` is a second, outside one.
  let stopAt = 0
  try { stopAt = hardStopAt(notBefore) } catch { stopAt = Date.now() }
  const watchdog = setTimeout(() => {
    if (child && child.exitCode === null) child.kill('SIGKILL')
    manifest.failure = 'Hard stop reached (traffic deadline or maintenance window); k6 killed'
    manifest.endedAt = new Date().toISOString()
    save().catch(() => undefined).finally(() => process.exit(1))
  }, Math.max(0, stopAt - Date.now()))
  process.on('SIGTERM', terminate)
  process.on('SIGINT', terminate)
  try {
    validateWindow(release, notBefore)
    for (const vus of STAGES) {
      validateWindow(release, notBefore)
      await health()
      // The whole stage, its deadline, one poll and the kill grace, must end before the traffic deadline.
      assertTrafficFits(notBefore, STAGE_BUDGET_MS)
      const deadline = hardStopAt(notBefore)
      const stageStart = Date.now()
      const stage = { vus, startedAt: new Date(stageStart).toISOString(), counts: {}, completedHold: false, generatorSamples: [] }
      manifest.stages.push(stage)
      await save()
      const raw = `${out}/raw-${vus}.json`
      const log = createWriteStream(`${out}/k6-${vus}.txt`, { flags: 'wx' })
      const file = await open(raw, 'wx')
      await file.close()
      child = spawn('k6', ['run', '--quiet', '-e', 'BASE=https://marque.trade', '-e', `VUS=${vus}`, '-e', 'HOLD=90s', '--summary-export', `${out}/summary-${vus}.json`, '--out', `json=${raw}`, workload], { stdio: ['ignore', 'pipe', 'pipe'] })
      child.stdout.pipe(log, { end: false })
      child.stderr.pipe(log, { end: false })
      // A second, absolute bound: whatever the loop below does, k6 is killed at the traffic deadline.
      const hardStop = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL') }, Math.max(0, deadline - Date.now()))
      let finished = false, position = 0, pending = '', guardError
      const exited = new Promise((resolve, reject) => {
        child.once('error', error => { finished = true; reject(error) })
        child.once('close', (code, signal) => { finished = true; resolve({ code, signal }) })
      })
      // Read only new bytes, retaining incomplete lines between samples.
      const sample = async () => {
        const fd = await open(raw, 'r')
        try {
          const size = (await fd.stat()).size
          if (size > position) {
            const buffer = Buffer.alloc(size - position)
            const { bytesRead } = await fd.read(buffer, 0, buffer.length, position)
            position += bytesRead
            const lines = (pending + buffer.subarray(0, bytesRead).toString()).split('\n')
            pending = lines.pop()
            collectResponses(lines, stage.counts)
          }
        } finally { await fd.close() }
      }
      while (!finished) {
        await delay(STAGE_POLL_MS)
        try {
          stage.generatorSamples.push(await readGenerator())
          await sample()
          if (stage.counts['429']) throw new Error('Rate limit reached; admission limit is not backend throughput')
          if (Date.now() - stageStart > STAGE_DEADLINE_MS) throw new Error('Stage deadline exceeded')
          await health()
        } catch (error) { guardError = error; terminate(); break }
      }
      // Give k6 time to flush failed-run evidence, then bound shutdown.
      const killTimer = setTimeout(() => { if (!finished) child.kill('SIGKILL') }, KILL_GRACE_MS)
      const result = await exited
      clearTimeout(killTimer)
      clearTimeout(hardStop)
      await sample()
      log.end()
      Object.assign(stage, { ...result, endedAt: new Date(Date.now()).toISOString() })
      try {
        const summary = JSON.parse(await readFile(`${out}/summary-${vus}.json`, 'utf8'))
        stage.completedHold = measuredHoldCompleted(summary)
        stage.figures = stageFigures(summary)
      } catch { stage.holdCompletionUnknown = true }
      stage.generator = generatorStage(stage.generatorSamples)
      delete stage.generatorSamples
      try {
        if (guardError) throw guardError
        completedStage(result.code, stage.counts)
        if (!stage.completedHold) throw new Error('A full hold was not measured; no higher stage may start')
        stage.passed = true
      } catch (error) { stage.failure = error.message; await save(); throw error }
      await save()
      // Generator health: a stage the generator could barely drive still counts as passed (its pass rules are the
      // site's), but a higher stage from that generator would measure the generator, so none starts.
      if (stage.generator.saturated && vus !== STAGES.at(-1)) throw new Error('The load generator was saturated; no higher stage may start')
      if (vus !== STAGES.at(-1)) await delay(STAGE_GAP_MS)
    }
    manifest.passed = true
  } catch (error) {
    manifest.failure = error.message
    process.exitCode = 1
    console.error(error.message)
  } finally {
    clearTimeout(watchdog)
    terminate()
    manifest.endedAt = new Date().toISOString()
    await save()
  }
}
