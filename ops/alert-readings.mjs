const questCategories = ['rebalancing', 'grid', 'yield', 'health_factor']

/** The current coverage API reports all categories, without an inQuest property. */
export function categorySupplyReading(coverage) {
  if (coverage?.chainId !== 56 || !Array.isArray(coverage.categories)) throw new Error('Mainnet category coverage unavailable')
  const counts = questCategories.map(category => {
    const matches = coverage.categories.filter(row => row.category === category)
    if (matches.length !== 1 || !Number.isSafeInteger(matches[0].hireable) || matches[0].hireable < 0) {
      throw new Error(`Category coverage unavailable for ${category}`)
    }
    return { category, hireable: matches[0].hireable }
  })
  const low = counts.filter(row => row.hireable < 3)
  return { bad: low.length > 0, detail: (low.length ? low : counts).map(row => `${row.category} ${row.hireable}`).join(', ') }
}

const maximumKeeperHeartbeatAge = 12 * 60_000
const validCount = (value) => Number.isSafeInteger(value) && value >= 0

export function keeperReadings(row, now = Date.now()) {
  const age = now - new Date(row?.at ?? NaN).getTime()
  if (!Number.isFinite(age) || age < 0 || age > maximumKeeperHeartbeatAge) {
    return {
      heartbeat: { bad: true, detail: Number.isFinite(age) && age >= 0 ? `last completed cycle ${Math.floor(age / 60_000)} min ago` : 'keeper heartbeat is missing or invalid' },
      settlements: { bad: false, error: true, detail: 'settlement progress unavailable without a fresh keeper heartbeat' },
    }
  }
  const heartbeat = { bad: false, detail: `last completed cycle ${Math.floor(age / 60_000)} min ago` }
  const mainnet = row.status?.chains?.['56']
  if (!validCount(mainnet?.due) || !Array.isArray(mainnet.settled) || mainnet.settled.length > mainnet.due) {
    return { heartbeat, settlements: { bad: true, detail: 'latest keeper cycle has no valid mainnet settlement counts' } }
  }
  const pending = mainnet.due - mainnet.settled.length
  return { heartbeat, settlements: { bad: pending > 0, detail: `${pending} of ${mainnet.due} due mainnet settlements incomplete in the latest cycle` } }
}

const jobKey = (row) => `${row.chain_id}:${row.job_id}`
const chainName = (id) => (Number(id) === 56 ? 'mainnet' : 'testnet')
const hoursLeft = (expiredAt, now) => Math.round((Number(expiredAt) - now) / 360) / 10

/**
 * Internal dispute and deadline signal (DD 03.3). `rows` are open escrow jobs from PostgreSQL:
 * { chain_id, job_id, state (Marque's projection, packages/commerce/src/state.ts), expired_at (unix seconds) }.
 * Bad while any job is DISPUTED (the voters must act; past its deadline the buyer may reclaim), or any mainnet job is
 * FUNDED, undelivered and within `nearSeconds` of its deadline or past it without a refund.
 * `key` changes when the set of jobs changes, so a new dispute pages again while the signal is held.
 */
export function disputeExpiryReading(rows, now = Math.floor(Date.now() / 1000), nearSeconds = 24 * 3600) {
  if (!Array.isArray(rows)) throw new Error('job rows unavailable')
  const disputed = []; const nearing = []; const overdue = []
  for (const r of rows) {
    if (!r || !Number.isSafeInteger(Number(r.chain_id)) || !/^\d{1,20}$/.test(String(r.job_id))) throw new Error('malformed job row')
    if (r.state === 'DISPUTED') { disputed.push(r); continue }
    if (r.state !== 'FUNDED' || Number(r.chain_id) !== 56) continue
    const exp = Number(r.expired_at)
    if (!Number.isFinite(exp) || exp <= 0) throw new Error(`job ${jobKey(r)} has no deadline`)
    if (exp <= now) overdue.push(r)
    else if (exp - now <= nearSeconds) nearing.push(r)
  }
  const sort = (a, b) => jobKey(a).localeCompare(jobKey(b))
  disputed.sort(sort); nearing.sort(sort); overdue.sort(sort)
  const parts = []
  if (disputed.length) parts.push(`disputed, voters to act: ${disputed.map((r) => `${chainName(r.chain_id)} #${r.job_id}`).join(', ')}`)
  if (nearing.length) parts.push(`undelivered, deadline within ${Math.round(nearSeconds / 3600)} h: ${nearing.map((r) => `#${r.job_id} (${hoursLeft(r.expired_at, now)} h)`).join(', ')}`)
  if (overdue.length) parts.push(`past deadline, refund not yet claimed: ${overdue.map((r) => `#${r.job_id}`).join(', ')}`)
  const all = [...disputed, ...nearing, ...overdue]
  return { bad: all.length > 0, detail: parts.length ? parts.join('; ') : 'no disputed jobs and no mainnet job near its deadline', key: all.map(jobKey).join(',') }
}
