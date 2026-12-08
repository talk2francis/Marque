import { test } from 'node:test'
import assert from 'node:assert/strict'
import { categorySupplyReading, keeperReadings } from './alert-readings.mjs'

const sample = () => ({ chainId: 56, categories: [
  { category: 'yield', hireable: 2 }, { category: 'grid', hireable: 4 },
  { category: 'rebalancing', hireable: 7 }, { category: 'health_factor', hireable: 3 },
  { category: 'security', hireable: 0 },
] })
test('current API without inQuest reports the actual yield shortage', () => {
  assert.deepEqual(categorySupplyReading(sample()), { bad: true, detail: 'yield 2' })
})
test('zero is a measured shortage, not missing data', () => {
  const coverage = sample(); coverage.categories[0].hireable = 0
  assert.equal(categorySupplyReading(coverage).detail, 'yield 0')
})
test('healthy core categories clear while an extra security category does not page', () => {
  const coverage = sample(); coverage.categories[0].hireable = 3
  assert.equal(categorySupplyReading(coverage).bad, false)
})
test('unknown, duplicate or malformed coverage cannot produce a healthy reading', () => {
  for (const coverage of [null, {}, { ...sample(), chainId: 97 }, { ...sample(), categories: [] },
    { ...sample(), categories: [...sample().categories, { category: 'yield', hireable: 5 }] },
    ...[null, '3', -1, 2.5].map(hireable => ({ ...sample(), categories: sample().categories.map(row => row.category === 'yield' ? { ...row, hireable } : row) })),
  ]) assert.throws(() => categorySupplyReading(coverage))
})

test('keeper heartbeat detects the production failure independently of public pulse', () => {
  const now = Date.parse('2026-12-04T08:13:35Z')
  for (const at of ['2026-12-04T05:22:20Z', 'invalid', '2026-12-04T08:14:00Z', undefined]) {
    const r = keeperReadings({ at }, now)
    assert.equal(r.heartbeat.bad, true)
    assert.equal(r.settlements.error, true)
  }
  assert.equal(keeperReadings(undefined, now).heartbeat.bad, true)
})

test('keeper settlement backlog detects partial success and clears after full completion', () => {
  const now = Date.parse('2026-12-04T08:22:00Z')
  const at = new Date(now - 300_000)
  const read = (due, settled) => keeperReadings({ at, status: { chains: { 56: { due, settled } } } }, now)
  assert.equal(read(2, []).heartbeat.bad, false)
  assert.equal(read(2, []).settlements.bad, true)
  assert.equal(read(2, [{}]).settlements.bad, true)
  assert.equal(read(2, [{}, {}]).settlements.bad, false)
  assert.equal(read(0, []).settlements.bad, false)
  assert.equal(read(0, [{}]).settlements.bad, true)
  assert.equal(read('0', []).settlements.bad, true)
})

import { disputeExpiryReading } from './alert-readings.mjs'
const NOW = 1_765_000_000
const job = (o) => ({ chain_id: 56, job_id: '100', state: 'FUNDED', expired_at: NOW + 7 * 86400, ...o })
test('quiet when nothing is disputed or near its deadline', () => {
  const r = disputeExpiryReading([job({}), job({ job_id: '101', state: 'PAID' }), job({ job_id: '102', state: 'REFUNDED' })], NOW)
  assert.equal(r.bad, false); assert.equal(r.key, '')
})
test('a disputed job still awaiting voters pages on either chain', () => {
  const r = disputeExpiryReading([job({ chain_id: 97, job_id: '7', state: 'DISPUTED' })], NOW)
  assert.equal(r.bad, true); assert.match(r.detail, /disputed, voters to act: testnet #7/); assert.equal(r.key, '97:7')
})
test('mainnet funded jobs near or past the deadline page; testnet ones do not', () => {
  const r = disputeExpiryReading([job({ job_id: '1', expired_at: NOW + 3 * 3600 }), job({ job_id: '2', expired_at: NOW - 60 }), job({ chain_id: 97, job_id: '3', expired_at: NOW + 60 })], NOW)
  assert.equal(r.bad, true); assert.match(r.detail, /deadline within 24 h: #1 \(3 h\)/); assert.match(r.detail, /refund not yet claimed: #2/); assert.equal(r.key, '56:1,56:2')
})
test('a new dispute changes the key so it pages again', () => {
  const a = disputeExpiryReading([job({ job_id: '5', state: 'DISPUTED' })], NOW)
  const b = disputeExpiryReading([job({ job_id: '5', state: 'DISPUTED' }), job({ job_id: '6', state: 'DISPUTED' })], NOW)
  assert.notEqual(a.key, b.key)
})
test('missing or malformed rows cannot read as healthy', () => {
  assert.throws(() => disputeExpiryReading(null, NOW))
  assert.throws(() => disputeExpiryReading([{ chain_id: 56, job_id: 'x' }], NOW))
  assert.throws(() => disputeExpiryReading([job({ expired_at: null })], NOW))
})
