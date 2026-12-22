import { describe, expect, it } from 'vitest'
import { MCS_CHECKER_HISTORY, historicalChecker } from './code-anchor-history'
import { MCS_CODE_ANCHOR } from './code-anchor'
import { buildWarrantBundle, verifyWarrantBundle } from './portable'
import { grade, stableHash } from './harness'
import { caseCommitment } from './warrant-contract'
import { correctAnswer } from './stubs'
import type { ConformanceOutcome, TestCase } from './types'
import type { HfGroundTruth } from './tests/mcs-hf-1'

const A142 = '0xa142a1a4d6e2395c3032b8e683d731b5f021f5b5568ec55d383d005be56dde3f'
const SRC_DEC = '0x078e4957f97e2f6c20c44f77f479c6602733231673519547a061f2074a070503'
const C1D9078 = 'c1d9078'
const A4017 = '0x40177512731a641891990398d43aac58aa2f619725781bde8dd6cd23a3243e2b'
const A7839 = '0x783966264232e1d679201c6de7b11135c345c77f5b4c7c65076ed837f2228a59'
const AE91C = '0xe91c24fbd9e0f24512396f5ab4d8347f3892e1a2c83655464063f7bd58e64985'
const A854C = '0x854cfd75ec49a87ff4e7a7a7475252ab718c81629a8c00162087a5a7e50f33cd'
const worker = 'first_party_config'

describe('production checker history', () => {
  it('is well formed: ordered states, separate hosts, full digests and commits', () => {
    const hex = (n: number) => new RegExp(`^0x[0-9a-f]{${n}}$`)
    let lastUntil = 0
    for (const h of MCS_CHECKER_HISTORY) {
      // Every host has a closed evidence period; none runs on without an end.
      expect(Number.isFinite(Date.parse(h.from)) && Number.isFinite(Date.parse(h.until))).toBe(true)
      expect(Date.parse(h.from)).toBeGreaterThanOrEqual(lastUntil)
      expect(Date.parse(h.until)).toBeGreaterThan(Date.parse(h.from))
      expect(h.evidence.length).toBeGreaterThan(20)
      lastUntil = Date.parse(h.until)
      expect(h.states[0]!.from).toBe(h.from)
      if (h.workerLogFrom !== null) expect(Date.parse(h.workerLogFrom)).toBeGreaterThanOrEqual(Date.parse(h.from))
      for (const w of h.workerStarts) expect(Date.parse(w) >= Date.parse(h.from) && Date.parse(w) < Date.parse(h.until)).toBe(true)
      // A worker already running at `from` started before it, and is claimed only where a start log is held.
      if (h.workerAtFrom !== undefined) { expect(h.workerLogFrom).not.toBeNull(); expect(Date.parse(h.workerAtFrom)).toBeLessThan(Date.parse(h.from)) }
      let prev = -Infinity
      for (const s of h.states) {
        expect(Date.parse(s.from)).toBeGreaterThan(prev); prev = Date.parse(s.from)
        expect(Date.parse(s.from)).toBeLessThan(Date.parse(h.until))
        expect(s.source).toMatch(hex(64)); expect(s.anchor).toMatch(hex(64))
        for (const c of s.commits) expect(c).toMatch(/^[0-9a-f]{40}$/)
      }
      expect([...h.workerStarts].sort()).toEqual([...h.workerStarts])
    }
  })
  it('never lists today\'s anchor: a result recording it is checked as current source', () => {
    expect(MCS_CHECKER_HISTORY.flatMap(h => h.states).some(s => s.anchor === MCS_CODE_ANCHOR.sha256)).toBe(false)
  })
  it('names the checker for a worker result after the worker start log begins', () => {
    const p = historicalChecker(A142, '2026-12-03T13:57:16.700Z', worker)
    expect(p).toMatchObject({ status: 'LEGACY_STALE_ANCHOR', host: 'production-1', sourceSha256: SRC_DEC, basis: 'WORKER_START_LOG' })
    expect(p.status !== 'NOT_ESTABLISHED' && p.commits.some(c => c.startsWith(C1D9078))).toBe(true)
  })
  it('confirms the anchor where it was accurate (13 to 16 November, from checkout history)', () => {
    expect(historicalChecker(A142, '2026-11-15T12:00:00Z', 'indexed_service')).toMatchObject({ status: 'HISTORICAL_MATCH', sourceSha256: A142, basis: 'CHECKOUT_HISTORY' })
  })
  it('covers the replacement host from the end of the write pause to its last readback, and no further', () => {
    expect(historicalChecker(A142, '2026-12-09T08:00:00Z', worker)).toMatchObject({ status: 'LEGACY_STALE_ANCHOR', host: 'production-2', sourceSha256: SRC_DEC })
    const outside = { status: 'NOT_ESTABLISHED', reason: 'outside_documented_evidence_period' }
    expect(historicalChecker(A142, '2026-12-08T01:00:00Z', worker)).toEqual(outside) // write pause
    expect(historicalChecker(A142, '2026-12-09T20:00:00Z', worker)).toMatchObject({ status: 'LEGACY_STALE_ANCHOR', host: 'production-2' })
    expect(historicalChecker(A4017, '2026-12-22T09:48:18Z', worker)).toMatchObject({ status: 'HISTORICAL_MATCH', host: 'production-2' })
    expect(historicalChecker(A4017, '2026-12-22T09:48:19Z', worker)).toEqual(outside) // the 22 Dec readback ends the record
    expect(historicalChecker(A4017, '2026-12-23T10:00:00Z', worker)).toEqual(outside) // later starts and deploys are not assumed
    expect(historicalChecker(A142, '2030-01-01T00:00:00Z', worker)).toEqual(outside)
  })
  it('22 Dec readback: result 16523 (MCS-HF-2, Keel, 21 Dec 21:27:41 UTC, recorded 0x4017...) was graded by the code it names', () => {
    for (const source of ['first_party_config', 'indexed_service']) {
      expect(historicalChecker(A4017, '2026-12-21T21:27:41.345Z', source)).toEqual({
        status: 'HISTORICAL_MATCH', host: 'production-2', sourceSha256: A4017, basis: 'WORKER_START_LOG',
        commits: ['a9958aed323a81f772ca5f28e63825749926da19'], // the checkout when the worker started on 21 Dec 09:27:36 UTC
      })
    }
  })
  it('22 Dec readback: the worker runs what it loaded at its start, not the checkout it later moved to', () => {
    // 22 Dec 07:24:50 to 07:42:03 the checkout was on 39265c7 (anchor 0x854c...), but the worker was not restarted.
    expect(historicalChecker(A4017, '2026-12-22T07:30:00Z', worker)).toMatchObject({ status: 'HISTORICAL_MATCH', commits: ['a9958aed323a81f772ca5f28e63825749926da19'] })
    expect(historicalChecker(A854C, '2026-12-22T07:30:00Z', worker)).toEqual({ status: 'NOT_ESTABLISHED', reason: 'recorded_anchor_not_in_production_history' })
    // 11 Dec 16:31:47 to 21 Dec 09:27:36 the worker ran 00b5769 (0x7839...) while the checkout moved through five sources.
    expect(historicalChecker(A7839, '2026-12-19T12:00:00Z', worker)).toMatchObject({ status: 'HISTORICAL_MATCH', basis: 'WORKER_START_LOG', commits: ['00b5769bfdb854234d0a377f9383412449b488d0'] })
    expect(historicalChecker(AE91C, '2026-12-19T12:00:00Z', worker)).toEqual({ status: 'NOT_ESTABLISHED', reason: 'recorded_anchor_not_in_production_history' })
    // Before the first start inside the period, the worker of 8 Dec 01:43:53 UTC wrote it, with c8e302ef loaded.
    expect(historicalChecker(A142, '2026-12-10T12:00:00Z', worker)).toMatchObject({ status: 'LEGACY_STALE_ANCHOR', sourceSha256: SRC_DEC, basis: 'WORKER_START_LOG', commits: ['c8e302ef0a650fdd8c094914df1503553d0a9590'] })
    // A record of 0x7839 before the worker that loaded it had started contradicts the record: not established.
    expect(historicalChecker(A7839, '2026-12-11T16:00:00Z', worker)).toEqual({ status: 'NOT_ESTABLISHED', reason: 'recorded_anchor_not_in_production_history' })
    // Hand-run results in the new period are still never matched.
    expect(historicalChecker(A4017, '2026-12-21T21:27:41.345Z', 'user_declared_endpoint')).toEqual({ status: 'NOT_ESTABLISHED', reason: 'not_written_by_production_worker' })
  })
  it('does not reach back before the first checkout record', () => {
    const first = MCS_CHECKER_HISTORY[0]!
    const before = new Date(Date.parse(first.from) - 1000).toISOString()
    expect(historicalChecker(first.states[0]!.anchor, before, worker)).toEqual({ status: 'NOT_ESTABLISHED', reason: 'outside_documented_evidence_period' })
    expect(historicalChecker(first.states[0]!.anchor, first.from, worker)).toMatchObject({ status: 'HISTORICAL_MATCH', host: first.id })
  })
  it('does not guess for hand-run results, contradicted records, or periods with several possible sources', () => {
    expect(historicalChecker(A142, '2026-12-03T13:57:16Z', 'user_declared_endpoint')).toEqual({ status: 'NOT_ESTABLISHED', reason: 'not_written_by_production_worker' })
    expect(historicalChecker(A142, '2026-12-03T13:57:16Z', undefined)).toEqual({ status: 'NOT_ESTABLISHED', reason: 'not_written_by_production_worker' })
    const older = MCS_CHECKER_HISTORY[0]!.states.find(s => s.anchor !== A142)!.anchor
    expect(historicalChecker(older, '2026-11-20T00:00:00Z', worker)).toEqual({ status: 'NOT_ESTABLISHED', reason: 'recorded_anchor_not_in_production_history' })
    // 7 to 13 November: one recorded anchor, several MCS sources, and no worker start log.
    const nov = MCS_CHECKER_HISTORY[0]!.states.filter(s => s.from >= '2026-11-07' && s.from < '2026-11-13T07:30')
    const mixed = nov[nov.length - 1]!.anchor
    expect(historicalChecker(mixed, '2026-11-13T07:00:00Z', worker)).toEqual({ status: 'NOT_ESTABLISHED', reason: 'several_checker_sources_possible' })
  })
})

describe('verifier: legacy anchor is not an integrity failure', () => {
  const ranAt = '2026-12-03T13:57:16.700Z'
  const agentId = '56:0x0000000000000000000000000000000000000001:42'
  const gt: HfGroundTruth = { address: '0x0000000000000000000000000000000000000002', healthFactor: 1.2, weightedCollateralUsd: 120, totalBorrowedUsd: 100, repayUsd: 40, targetHealthFactor: 2, primaryCollateral: 'BTCB', markets: [{ symbol: 'vBTC', underlyingSymbol: 'BTCB', collateralFactor: .8, priceUsd: 100, suppliedUsd: 150, borrowedUsd: 100, liquidationPriceUsd: 80 }] }
  const tc: TestCase = { id: 'synthetic-legacy-case', testId: 'MCS-HF-1', category: 'health_factor', chainId: 56, blockNumber: 100n, subject: { address: gt.address }, policy: { targetHealthFactor: 2 }, prompt: 'Synthetic immutable benchmark, never production activity.' }
  const make = (testCodeHash: string, selectionSource: string, at = ranAt) => {
    const response = correctAnswer('MCS-HF-1', gt)
    const request = { prompt: tc.prompt, caseId: tc.id, evidence: { version: 1, testCodeHash, groundTruthHash: stableHash(gt), caseHash: caseCommitment(tc, stableHash(gt)), caseCapturedAt: at, service: { agentId, kind: 'a2a', discoveryEndpoint: 'https://synthetic.invalid/card', serviceId: 9 }, invocation: { endpoint: 'https://synthetic.invalid/a2a', operation: 'message/send', responseTextSha256: '0x' + 'a'.repeat(64) }, selectionSource } }
    const outcome: ConformanceOutcome = { testId: 'MCS-HF-1', testVersion: '1.0.0', toleranceRevision: 1, category: 'health_factor', agentId, caseId: tc.id, blockNumber: '100', chainId: 56, pass: true, diffs: grade('MCS-HF-1', gt, response), failedFields: [], latencyMs: 1, costUsd: null, request, response, requestHash: stableHash(request), responseHash: stableHash(response), ranAt: at, error: null }
    return buildWarrantBundle({ testCase: tc, groundTruth: gt, groundTruthHash: stableHash(gt) }, outcome)
  }
  const asOfRecord = { now: new Date(Date.parse(ranAt) + 60_000) }

  it('a worker result with a stale anchor and an established checker keeps its verdict and says why', () => {
    expect(verifyWarrantBundle(make(A142, worker), asOfRecord)).toMatchObject({
      state: 'PASS_FOR_RECORDED_TEST', integrity: 'MATCH', testCode: 'LEGACY_STALE_ANCHOR', recordedCodeHash: A142,
      checkerProvenance: { status: 'LEGACY_STALE_ANCHOR', sourceSha256: SRC_DEC, basis: 'WORKER_START_LOG' },
    })
    expect(verifyWarrantBundle(make(A142, worker)).state).toBe('EXPIRED')
  })
  it('16523 as recorded (worker, 0x4017..., 21 Dec 21:27:41 UTC) verifies offline: historical match, verdict kept', () => {
    const at = '2026-12-21T21:27:41.345Z'
    expect(verifyWarrantBundle(make(A4017, worker, at), { now: new Date(Date.parse(at) + 60_000) })).toMatchObject({
      state: 'PASS_FOR_RECORDED_TEST', integrity: 'MATCH', testCode: 'HISTORICAL_MATCH', recordedCodeHash: A4017,
      checkerProvenance: { status: 'HISTORICAL_MATCH', host: 'production-2', sourceSha256: A4017, basis: 'WORKER_START_LOG', commits: ['a9958aed323a81f772ca5f28e63825749926da19'] },
    })
    // The same record written after the 22 Dec readback is not established yet: unavailable, never failed or passed.
    const later = '2026-12-22T10:00:00.000Z'
    expect(verifyWarrantBundle(make(A4017, worker, later), { now: new Date(Date.parse(later) + 60_000) })).toMatchObject({ state: 'UNAVAILABLE', testCode: 'UNSUPPORTED', checkerProvenance: { status: 'NOT_ESTABLISHED', reason: 'outside_documented_evidence_period' } })
    // Contradicted (the checkout's anchor, not the loaded one) and hand-run: unavailable.
    expect(verifyWarrantBundle(make(A854C, worker, '2026-12-22T07:30:00.000Z'), { now: new Date('2026-12-22T07:31:00Z') })).toMatchObject({ state: 'UNAVAILABLE', testCode: 'UNSUPPORTED' })
    expect(verifyWarrantBundle(make(A4017, 'user_declared_endpoint', at), { now: new Date(Date.parse(at) + 60_000) })).toMatchObject({ state: 'UNAVAILABLE', testCode: 'UNSUPPORTED' })
  })
  it('without an established checker the result is unavailable, never failed', () => {
    expect(verifyWarrantBundle(make(A142, 'user_declared_endpoint'), asOfRecord)).toMatchObject({
      state: 'UNAVAILABLE', integrity: 'MATCH', testCode: 'UNSUPPORTED',
      checkerProvenance: { status: 'NOT_ESTABLISHED', reason: 'not_written_by_production_worker' }, replay: { agreesWithRecord: true },
    })
  })
  it('a changed answer under a legacy anchor is still an integrity failure', () => {
    const b = make(A142, worker)
    b.payload.result.response = { ...(b.payload.result.response as object), healthFactor: 9 }
    b.hash = stableHash(b.payload)
    expect(verifyWarrantBundle(b, asOfRecord)).toMatchObject({ state: 'FAILED', reason: 'content_digest_mismatch' })
    // A verdict that does not follow from its own recorded diffs fails under any checker.
    const c = make(A142, worker); c.payload.result.pass = false; c.hash = stableHash(c.payload)
    expect(verifyWarrantBundle(c, asOfRecord)).toMatchObject({ state: 'FAILED', reason: 'recorded_verdict_inconsistent' })
    const d = make(A142, worker); d.payload.result.failedFields = ['healthFactor']; d.hash = stableHash(d.payload)
    expect(verifyWarrantBundle(d, asOfRecord)).toMatchObject({ state: 'FAILED', reason: 'recorded_verdict_inconsistent' })
  })
  // An older checker graded a field differently: the record is internally consistent, but today's re-grade differs.
  const regradedDifferently = (testCodeHash: string, selectionSource: string) => {
    const b = make(testCodeHash, selectionSource)
    const diffs = b.payload.result.diffs as Array<Record<string, unknown>>
    b.payload.result.diffs = diffs.map((x, i) => i === 0 ? { ...x, expected: 'graded by an older rule' } : x)
    b.hash = stableHash(b.payload)
    return b
  }
  it('when today\'s checker is not the one that ran, a different re-grade is unavailable, never failed or passed', () => {
    for (const source of [worker, 'user_declared_endpoint']) {
      expect(verifyWarrantBundle(regradedDifferently(A142, source), asOfRecord)).toMatchObject({
        state: 'UNAVAILABLE', integrity: 'MATCH', replay: { agreesWithRecord: false, disagreement: 'CHECKER_DIFFERS_FROM_RECORDED_RUN' },
      })
    }
    // A result outside the documented period, with an older anchor, is treated the same way.
    const later = regradedDifferently(A142, worker); later.payload.result.ranAt = '2026-12-12T00:00:00.000Z'; later.hash = stableHash(later.payload)
    expect(verifyWarrantBundle(later, { now: new Date('2026-12-12T00:01:00Z') })).toMatchObject({ state: 'UNAVAILABLE', replay: { disagreement: 'CHECKER_DIFFERS_FROM_RECORDED_RUN' } })
  })
  it('when today\'s checker is the one that ran, a different re-grade is an integrity failure', () => {
    expect(verifyWarrantBundle(regradedDifferently(MCS_CODE_ANCHOR.sha256, worker), asOfRecord)).toMatchObject({
      state: 'FAILED', testCode: 'MATCH', replay: { agreesWithRecord: false, disagreement: 'SAME_CHECKER' },
    })
    expect(verifyWarrantBundle(make(MCS_CODE_ANCHOR.sha256, worker), asOfRecord)).toMatchObject({ state: 'PASS_FOR_RECORDED_TEST', replay: { disagreement: null } })
  })
})
