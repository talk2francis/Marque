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
