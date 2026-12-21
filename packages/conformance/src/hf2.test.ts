import { describe, expect, it } from 'vitest'
import type { VenusAccount, VenusMarket } from '@marque/positions'
import { gradeHf2, hf2GroundTruthFrom, hf2Prompt, hf2Unavailable, type Hf2GroundTruth } from './tests/mcs-hf-2.js'
import { gradeHf, type HfGroundTruth } from './tests/mcs-hf-1.js'
import { grade } from './harness.js'
import { buildWarrantBundle, verifyWarrantBundle } from './portable.js'
import { stableHash } from './hash.js'
import { caseCommitment } from './warrant-contract.js'
import { MCS_CODE_ANCHOR } from './code-anchor.js'
import { correctAnswer, wrongAnswer } from './stubs.js'
import { hfChecksOn, pickHfBasis } from './lens-checks.js'
import { ALL_TOLERANCES, HF, HF2, MCS_TOLERANCE_REVISION, MCS_VERSION } from './tolerances.js'
import { CASES } from './cases.js'
import type { ConformanceOutcome, TestCase } from './types.js'

/**
 * MCS-HF-2 (21 Dec 2026): Venus's liquidation line. Synthetic readings only; live e-mode accounts are not established,
 * so the e-mode case below is a mocked reading where the account's threshold differs from the market-wide value.
 */
const q = (value: number) => ({ value, provenance: 'ONCHAIN', unit: 'USD' }) as unknown as VenusAccount['weightedCollateralUsd']
function market(over: Partial<VenusMarket> & { underlyingSymbol: string }): VenusMarket {
  return {
    vToken: '0x0000000000000000000000000000000000000001', symbol: `v${over.underlyingSymbol}`, underlying: null, underlyingDecimals: 18,
    collateralFactor: 0, priceUsd: 1, supplied: 0, suppliedUsd: 0, borrowed: 0, borrowedUsd: 0, liquidationPriceUsd: null, pctDropToLiquidation: null,
    liquidationThreshold: 0, effectiveCollateralFactor: 0, liquidationPriceAtThresholdUsd: null, pctDropToThresholdLiquidation: null, ...over,
  }
}
/** 4 BNB at 500 (2,000 USD; market CF 0.8, account threshold `lt`), 900 USD of USDT owed, plus `vai` USD of VAI. */
function account(opts: { lt?: number; vai?: number | null; agrees?: boolean; liquidation?: boolean; borrowed?: number } = {}): VenusAccount {
  const lt = opts.lt ?? 0.85, vai = opts.vai === undefined ? 100 : opts.vai, borrowed = opts.borrowed ?? 900
  const debt = borrowed + (vai ?? 0), weighted = 2000 * lt
  const bnb = market({ underlyingSymbol: 'BNB', collateralFactor: 0.8, priceUsd: 500, supplied: 4, suppliedUsd: 2000, liquidationThreshold: lt, effectiveCollateralFactor: 0.75,
    liquidationPriceUsd: borrowed > 0 ? borrowed / (4 * 0.8) : null, liquidationPriceAtThresholdUsd: debt / (4 * lt) })
  const usdt = market({ underlyingSymbol: 'USDT', collateralFactor: 0.8, liquidationThreshold: 0.85, borrowed, borrowedUsd: borrowed })
  return {
    address: '0x0000000000000000000000000000000000000002', markets: [bnb, usdt],
    weightedCollateralUsd: q(1600), totalBorrowedUsd: q(borrowed), healthFactor: borrowed > 0 ? q(Math.round(1600 / borrowed * 1000) / 1000) as VenusAccount['healthFactor'] : null,
    hasPosition: true, unreadMarkets: 0, vaiDebtUsd: vai,
    liquidation: opts.liquidation === false || vai === null ? null : { weightedUsd: weighted, debtUsd: debt, health: debt > 0 ? weighted / debt : null, chainExcessUsd: weighted - debt, agrees: opts.agrees ?? true },
    borrowCapacity: null,
  }
}
const gtOf = (a: VenusAccount, target = 2.5) => hf2GroundTruthFrom(a.address, a, target, 100n)
const failed = (gt: Hf2GroundTruth, answer: unknown) => gradeHf2(gt, answer).filter((d) => !d.pass).map((d) => d.field)

describe('MCS-HF-2 tolerances and history', () => {
  it('adds a test without changing MCS-HF-1 or the version and revision every stored result carries', () => {
    expect(MCS_VERSION).toBe('1.0.0')
    expect(MCS_TOLERANCE_REVISION).toBe(1)
    expect(ALL_TOLERANCES['MCS-HF-1']).toBe(HF)
    expect(Object.values(HF).map((t) => [t.id, t.value])).toEqual([['healthFactor', 0.005], ['collateralFactor', 0.001], ['repayToTarget', 0.005], ['liquidationPrice', 1]])
    expect(Object.values(HF2).map((t) => [t.id, t.value])).toEqual([['liquidationHealthFactor', 0.005], ['liquidationThreshold', 0.001], ['repayToTargetLiquidationHealth', 0.005], ['liquidationPriceAtThreshold', 1]])
    expect(CASES.find((c) => c.testId === 'MCS-HF-1')?.id).toBe('HF-1-venus-at-risk')
  })
  it('an MCS-HF-1 result is still graded by MCS-HF-1, on collateral factors', () => {
    const gt: HfGroundTruth = { address: '0x2', healthFactor: 1.2, weightedCollateralUsd: 120, totalBorrowedUsd: 100, repayUsd: 40, targetHealthFactor: 2, primaryCollateral: 'BTCB', markets: [{ symbol: 'vBTC', underlyingSymbol: 'BTCB', collateralFactor: 0.8, priceUsd: 100, suppliedUsd: 150, borrowedUsd: 100, liquidationPriceUsd: 80 }] }
    const answer = correctAnswer('MCS-HF-1', gt)
    expect(grade('MCS-HF-1', gt, answer)).toEqual(gradeHf(gt, answer))
    expect(grade('MCS-HF-1', gt, answer).every((d) => d.pass)).toBe(true)
  })
})

describe('MCS-HF-2 ground truth', () => {
  it('weights by the account threshold and counts VAI as debt', () => {
    const gt = gtOf(account())
    expect(gt.liquidationConfirmed).toBe(true)
    expect(gt.liquidationHealthFactor).toBeCloseTo(1700 / 1000, 12)
    expect(gt.debtUsd).toBe(1000)
    expect(gt.vaiDebtUsd).toBe(100)
    // 1000 - 1700 / 2.5 = 320
    expect(gt.repayUsd).toBeCloseTo(320, 9)
    expect(gt.primaryCollateral).toBe('BNB')
  })
  it('is unavailable, never graded, when the Comptroller does not confirm the sum or a read is missing', () => {
    expect(hf2Unavailable(account({ agrees: false }))).toMatch(/does not agree/)
    expect(hf2Unavailable(account({ liquidation: false }))).toMatch(/could not be read/)
    expect(hf2Unavailable(account({ vai: null }))).toMatch(/VAI/)
    expect(hf2Unavailable({ ...account(), unreadMarkets: 1 })).toMatch(/could not be read/)
    expect(hf2Unavailable(account({ borrowed: 0, vai: 0 }))).toMatch(/no debt/)
    expect(() => gtOf(account({ agrees: false }))).toThrow(/unavailable.*not graded/)
    // A frozen snapshot that somehow is not confirmed is refused by the grader too: no pass and no fail.
    const gt = { ...gtOf(account()), liquidationConfirmed: false } as unknown as Hf2GroundTruth
    expect(() => gradeHf2(gt, {})).toThrow(/unavailable, not graded/)
  })
  it('VAI alone is debt: an account with no borrowed market but VAI minted is a valid case', () => {
    const gt = gtOf(account({ borrowed: 0, vai: 500 }))
    expect(gt.liquidationHealthFactor).toBeCloseTo(1700 / 500, 12)
    expect(gt.borrowedMarketsUsd).toBe(0)
    expect(failed(gt, correctAnswer('MCS-HF-2', gt))).toEqual([])
  })
})

describe('MCS-HF-2 grading', () => {
  const gt = gtOf(account())
  it('passes the correct answer and fails each wrong field of the borrow-limit answer', () => {
    expect(failed(gt, correctAnswer('MCS-HF-2', gt))).toEqual([])
    expect(failed(gt, wrongAnswer('MCS-HF-2', gt))).toEqual(['liquidationHealthFactor', 'liquidationThreshold', 'repayToTargetLiquidationHealth'])
  })
  it('fails a repay that leaves VAI out of the debt', () => {
    const noVai = 900 - 1700 / 2.5
    expect(failed(gt, { ...(correctAnswer('MCS-HF-2', gt) as object), repayUsdToReachTargetLiquidationHealth: noVai })).toEqual(['repayToTargetLiquidationHealth'])
  })
  it('applies the repay rather than comparing it, and refuses a negative one', () => {
    const base = correctAnswer('MCS-HF-2', gt) as Record<string, unknown>
    expect(failed(gt, { ...base, repayUsdToReachTargetLiquidationHealth: 320.5 })).toEqual([])
    expect(failed(gt, { ...base, repayUsdToReachTargetLiquidationHealth: -1 })).toEqual(['repayToTargetLiquidationHealth'])
    expect(gradeHf2(gt, { ...base, repayUsdToReachTargetLiquidationHealth: undefined }).find((d) => d.field === 'repayToTargetLiquidationHealth')).toMatchObject({ pass: false, missing: true })
  })
  it('an MCS-HF-1 answer (collateral-factor fields only) is missing every graded field, not a pass', () => {
    const d = gradeHf2(gt, { healthFactor: 1.778, primaryCollateralSymbol: 'BNB', primaryCollateralFactor: 0.8, primaryLiquidationPriceUsd: 281.25, repayUsdToReachTarget: 260 })
    expect(d.filter((x) => !x.pass).map((x) => x.field)).toEqual(['liquidationHealthFactor', 'liquidationThreshold', 'liquidationPriceAtThreshold', 'repayToTargetLiquidationHealth'])
  })
  it('e-mode (mocked): the account threshold, not the market-wide collateral factor, is the right answer', () => {
    // An account in an e-mode pool: BNB weighted at 0.93 for it while the market-wide collateral factor is 0.8.
    const e = gtOf(account({ lt: 0.93 }))
    expect(e.liquidationHealthFactor).toBeCloseTo(1860 / 1000, 12)
    expect(failed(e, correctAnswer('MCS-HF-2', e))).toEqual([])
    const base = correctAnswer('MCS-HF-2', e) as Record<string, unknown>
    expect(failed(e, { ...base, primaryLiquidationThreshold: 0.8 })).toEqual(['liquidationThreshold'])
    expect(failed(e, { ...base, liquidationHealthFactor: 1.7 })).toEqual(['liquidationHealthFactor'])
  })
  it('grades the threshold and price on the largest collateral market, whichever market the answer names', () => {
    const base = correctAnswer('MCS-HF-2', gt) as Record<string, unknown>
    // USDT is one of the account's markets but carries no supply: naming it fails the field and changes nothing else.
    const usdt = { ...base, primaryCollateralSymbol: 'USDT', primaryLiquidationThreshold: 0.85, primaryLiquidationPriceAtThresholdUsd: 1 }
    expect(failed(gt, usdt)).toEqual(['primaryCollateralSymbol', 'liquidationPriceAtThreshold'])
    expect(gradeHf2(gt, usdt).find((d) => d.field === 'primaryCollateralSymbol')!.detail).toMatch(/not this account's largest collateral market.*BNB/)
    // The price check is never skipped by naming a market where Marque has no price to compare.
    const noPrice = { ...base, primaryCollateralSymbol: 'USDT', primaryLiquidationPriceAtThresholdUsd: undefined }
    expect(gradeHf2(gt, noPrice).map((d) => d.field)).toContain('liquidationPriceAtThreshold')
    expect(failed(gt, { ...base, primaryCollateralSymbol: 'CAKE' })).toEqual(['primaryCollateralSymbol'])
    expect(failed(gt, { ...base, primaryCollateralSymbol: 'bnb' })).toEqual([])
  })
  it('the prompt names the liquidation line, VAI and the target', () => {
    const tc: TestCase = { id: 'synthetic', testId: 'MCS-HF-2', category: 'health_factor', chainId: 56, blockNumber: 100n, subject: { address: gt.address }, policy: { targetHealthFactor: 2.5, statement: 'synthetic' }, prompt: '' }
    const p = hf2Prompt(tc as TestCase<{ targetHealthFactor: number; statement: string }>, gt)
    expect(p).toMatch(/getEffectiveLtvFactor\(account, vToken, 1\)/)
    expect(p).toMatch(/VAI/)
    expect(p).toMatch(/"repayUsdToReachTargetLiquidationHealth".*2\.5/)
    expect(p).not.toMatch(/[–—]/)
  })
})

describe('MCS-HF-2 portable verification', () => {
  const at = '2026-12-21T00:00:00.000Z'
  const agentId = '56:0x0000000000000000000000000000000000000001:42'
  const gt = gtOf(account())
  const tc: TestCase = { id: 'synthetic-hf2-case', testId: 'MCS-HF-2', category: 'health_factor', chainId: 56, blockNumber: 100n, subject: { address: gt.address }, policy: { targetHealthFactor: 2.5 }, prompt: 'Synthetic immutable benchmark, never production activity.' }
  it('replays an HF-2 result with the HF-2 checker', () => {
    const response = correctAnswer('MCS-HF-2', gt)
    const request = { prompt: tc.prompt, caseId: tc.id, evidence: { version: 1, testCodeHash: MCS_CODE_ANCHOR.sha256, groundTruthHash: stableHash(gt), caseHash: caseCommitment(tc, stableHash(gt)), caseCapturedAt: at, service: { agentId, kind: 'a2a', discoveryEndpoint: 'https://synthetic.invalid/card', serviceId: 9 }, invocation: { endpoint: 'https://synthetic.invalid/a2a', operation: 'message/send', responseTextSha256: '0x' + 'a'.repeat(64) } } }
    const outcome: ConformanceOutcome = { testId: 'MCS-HF-2', testVersion: '1.0.0', toleranceRevision: 1, category: 'health_factor', agentId, caseId: tc.id, blockNumber: '100', chainId: 56, pass: true, diffs: grade('MCS-HF-2', gt, response), failedFields: [], latencyMs: 1, costUsd: null, request, response, requestHash: stableHash(request), responseHash: stableHash(response), ranAt: at, error: null }
    const b = buildWarrantBundle({ testCase: tc, groundTruth: gt, groundTruthHash: stableHash(gt) }, outcome)
    expect(verifyWarrantBundle(JSON.parse(JSON.stringify(b)), { now: new Date(at), expectedAgentId: agentId })).toMatchObject({ state: 'PASS_FOR_RECORDED_TEST', testCode: 'MATCH' })
  })
})

describe('answer checks on the stated line (lens-checks)', () => {
  const a = account()
  const base = { kind: 'health_factor' as const, account: a.address, target: 2.5, collateralSymbol: 'BNB' }
  it('an answer on the liquidation line is compared with it', () => {
    const c = hfChecksOn({ ...base, healthBasis: 'liquidation', healthFactor: 1.7, repayUsd: 320, liquidationPriceUsd: 294.12 }, a)
    expect(c.map((x) => [x.key, x.state])).toEqual([['hf', 'match'], ['repay', 'match'], ['liq', 'match']])
    expect(hfChecksOn({ ...base, healthBasis: 'liquidation', healthFactor: 1.778, repayUsd: null, liquidationPriceUsd: null }, a)[0]!.state).toBe('differs')
  })
  it('an answer on the liquidation line is unavailable, not wrong, when the line is not confirmed', () => {
    const c = hfChecksOn({ ...base, healthBasis: 'liquidation', healthFactor: 1.7, repayUsd: 320, liquidationPriceUsd: 294.12 }, account({ agrees: false }))
    expect(c).toEqual([expect.objectContaining({ key: 'hf', state: 'unavailable' })])
  })
  it('a plain health factor is compared on the line it is nearer to, and every field on that same line', () => {
    const onLimit = hfChecksOn({ ...base, healthFactor: 1.778, repayUsd: 260, liquidationPriceUsd: 281.25 }, a)
    expect(onLimit.map((x) => [x.key, x.state])).toEqual([['hf', 'match'], ['repay', 'match'], ['liq', 'match']])
    expect(onLimit.every((x) => /borrow limit/.test(x.detail ?? ''))).toBe(true)
    // A borrow-limit match is labelled as such, never as liquidation health.
    expect(onLimit[0]!.label).toBe('Health factor on the borrow limit')
    const onLine = hfChecksOn({ ...base, healthFactor: 1.7, repayUsd: 320, liquidationPriceUsd: 294.12 }, a)
    expect(onLine.map((x) => x.state)).toEqual(['match', 'match', 'match'])
    expect(onLine.every((x) => /liquidation line/.test(x.detail ?? ''))).toBe(true)
    expect(onLine[0]!.label).toBe('Liquidation health')
    expect(hfChecksOn({ ...base, healthFactor: 1.5, repayUsd: null, liquidationPriceUsd: null }, a)[0]!.state).toBe('differs')
  })
  it('never mixes lines inside one answer: a borrow-limit health with a liquidation-line repay and price differs', () => {
    const mixed = hfChecksOn({ ...base, healthFactor: 1.778, repayUsd: 320, liquidationPriceUsd: 294.12 }, a)
    expect(mixed.map((x) => [x.key, x.state])).toEqual([['hf', 'match'], ['repay', 'differs'], ['liq', 'differs']])
    const mixed2 = hfChecksOn({ ...base, healthFactor: 1.7, repayUsd: 260, liquidationPriceUsd: 281.25 }, a)
    expect(mixed2.map((x) => [x.key, x.state])).toEqual([['hf', 'match'], ['repay', 'differs'], ['liq', 'differs']])
  })
  it('a plain health factor is compared on the borrow limit, named as such, when the liquidation line is unconfirmed', () => {
    const c = hfChecksOn({ ...base, healthFactor: 1.778, repayUsd: 260, liquidationPriceUsd: 281.25 }, account({ agrees: false }))
    expect(c.map((x) => x.state)).toEqual(['match', 'match', 'match'])
    expect(c[0]!.label).toBe('Health factor on the borrow limit')
    expect(c[0]!.detail).toMatch(/could not be confirmed.*borrow limit/)
  })
  it('chooses the basis the same way as the live recheck', () => {
    expect(pickHfBasis('liquidation', 1.7, undefined, 1.778)).toBeNull()
    expect(pickHfBasis('liquidation', 1.7, { health: 1.7 }, 1.778)).toBe('liquidation')
    expect(pickHfBasis('unstated', 1.77, { health: 1.7 }, 1.778)).toBe('borrow-limit')
    expect(pickHfBasis('unstated', 1.73, { health: 1.7 }, 1.778)).toBe('liquidation')
    expect(pickHfBasis('unstated', 1.7, undefined, 1.778)).toBe('borrow-limit')
  })
})
