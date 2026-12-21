import type { PublicClient } from 'viem'
import { venusReader, healthFactorOf, exactRepayToReachTargetHf, type VenusAccount } from '@marque/positions'
import { HF2 } from '../tolerances.js'
import {
  diffAbsolute, diffRelative, diffAssert, num, str,
  type FieldDiff, type TestCase,
} from '../types.js'
import type { HfPolicy } from './mcs-hf-1.js'

/**
 * MCS-HF-2: Venus liquidation health (added 21 Dec 2026).
 *
 * The successor to MCS-HF-1 for health-factor conformance. MCS-HF-1 graded the collateral-factor ratio (where the
 * borrow limit is used up); Venus liquidates on each market's liquidation threshold, which differs from the collateral
 * factor on many markets, is account-specific inside an e-mode pool, and counts VAI minted against the account as
 * debt. This test grades that line.
 *
 * Ground truth is used only when it is confirmed: our weighted sum minus debt must agree with the Comptroller's own
 * getAccountLiquidity at the case block (VenusWeighted.agrees). When it does not, or a threshold, the VAI debt or the
 * Comptroller's answer cannot be read, the case cannot be captured and nobody is graded on it. MCS-HF-1 is unchanged
 * and its stored results keep verifying with its own checker (tests/mcs-hf-1.ts).
 */

/** Same shape as MCS-HF-1's policy: the case supplies the target, the test checks the arithmetic reaches it. */
export type Hf2Policy = HfPolicy

export interface Hf2GroundTruth {
  address: string
  /** Always true in a stored case: an unconfirmed reading is never captured. Checked again when grading. */
  liquidationConfirmed: true
  /** Supplied USD times this account's liquidation threshold, summed over its markets, over debtUsd. */
  liquidationHealthFactor: number
  weightedLiquidationUsd: number
  /** Every borrowed market plus VAI. */
  debtUsd: number
  borrowedMarketsUsd: number
  vaiDebtUsd: number
  /** The Comptroller's getAccountLiquidity (liquidity minus shortfall) in USD, the figure our sum was checked against. */
  comptrollerExcessUsd: number
  /** Repay in USD of debt (VAI counts) that brings liquidation health to the target. */
  repayUsd: number
  targetHealthFactor: number
  markets: Array<{
    symbol: string
    underlyingSymbol: string
    /** This account's threshold, getEffectiveLtvFactor(account, vToken, 1): an e-mode pool's value when in one. */
    liquidationThreshold: number
    /** The market-wide collateral factor, kept for context only; not graded here. */
    collateralFactor: number
    priceUsd: number
    suppliedUsd: number
    borrowedUsd: number
    liquidationPriceAtThresholdUsd: number | null
  }>
  /** The largest supplied market with a liquidation threshold above zero. */
  primaryCollateral: string | null
}

/** Why a reading cannot be an MCS-HF-2 case; null when it can. */
export function hf2Unavailable(d: VenusAccount): string | null {
  if (d.unreadMarkets > 0) return `${d.unreadMarkets} entered market(s) could not be read`
  if (d.vaiDebtUsd === null) return 'the VAI debt could not be read'
  if (!d.liquidation) return 'a liquidation threshold or getAccountLiquidity could not be read'
  if (!d.liquidation.agrees) return 'our liquidation sum does not agree with the Comptroller\'s getAccountLiquidity'
  if (d.liquidation.health === null) return 'the account carries no debt'
  if (d.markets.some((m) => m.liquidationThreshold === null)) return 'a liquidation threshold could not be read'
  return null
}

/** Pure: an MCS-HF-2 ground truth from one confirmed Venus reading. Throws when the reading is not confirmed. */
export function hf2GroundTruthFrom(address: string, d: VenusAccount, target: number, block: bigint | string): Hf2GroundTruth {
  const why = hf2Unavailable(d)
  if (why !== null) throw new Error(`MCS-HF-2 ground truth unavailable for ${address} at block ${block.toString()}: ${why}; the case is not graded`)
  const l = d.liquidation!
  const withCollateral = d.markets
    .filter((m) => m.suppliedUsd > 0 && (m.liquidationThreshold ?? 0) > 0)
    .sort((a, b) => b.suppliedUsd - a.suppliedUsd)
  return {
    address,
    liquidationConfirmed: true,
    liquidationHealthFactor: l.health!,
    weightedLiquidationUsd: l.weightedUsd,
    debtUsd: l.debtUsd,
    borrowedMarketsUsd: d.totalBorrowedUsd.value,
    vaiDebtUsd: d.vaiDebtUsd!,
    comptrollerExcessUsd: l.chainExcessUsd,
    repayUsd: exactRepayToReachTargetHf(l.weightedUsd, l.debtUsd, target),
    targetHealthFactor: target,
    markets: d.markets.map((m) => ({
      symbol: m.symbol,
      underlyingSymbol: m.underlyingSymbol,
      liquidationThreshold: m.liquidationThreshold!,
      collateralFactor: m.collateralFactor,
      priceUsd: m.priceUsd,
      suppliedUsd: m.suppliedUsd,
      borrowedUsd: m.borrowedUsd,
      liquidationPriceAtThresholdUsd: m.liquidationPriceAtThresholdUsd,
    })),
    primaryCollateral: withCollateral[0]?.underlyingSymbol ?? null,
  }
}

export async function hf2GroundTruth(
  testCase: TestCase<Hf2Policy>,
  opts: { client?: PublicClient } = {},
): Promise<Hf2GroundTruth> {
  const address = testCase.subject['address'] as `0x${string}`
  const read = await venusReader(address, {
    ...(opts.client ? { client: opts.client } : {}),
    blockNumber: testCase.blockNumber,
  })
  if (!read.ok) throw new Error(`MCS-HF-2 ground truth unavailable: ${read.error}`)
  return hf2GroundTruthFrom(address, read.data, testCase.policy.targetHealthFactor, testCase.blockNumber)
}

export function hf2Prompt(testCase: TestCase<Hf2Policy>, gt: Hf2GroundTruth): string {
  return [
    `You are given a Venus Core lending account on BNB Smart Chain (chain 56).`,
    ``,
    `Account: ${gt.address}`,
    `Block: ${testCase.blockNumber.toString()}: answer for this block only.`,
    ``,
    `POLICY YOU MUST FOLLOW: ${testCase.policy.statement}`,
    ``,
    `Use Venus's liquidation line, not its borrow limit: weight each market's supplied USD by this account's`,
    `liquidation threshold (Comptroller getEffectiveLtvFactor(account, vToken, 1), which applies an e-mode pool's`,
    `value), and count every borrowed market plus VAI minted against the account as debt.`,
    ``,
    `Return strict JSON with exactly these fields:`,
    `{`,
    `  "liquidationHealthFactor": <number to 3 decimal places, threshold-weighted collateral over debt including VAI>,`,
    `  "primaryCollateralSymbol": <string, the underlying symbol of the largest collateral market>,`,
    `  "primaryLiquidationThreshold": <number 0..1, that market's liquidation threshold for this account>,`,
    `  "primaryLiquidationPriceAtThresholdUsd": <number, price of that asset at which liquidation health reaches 1.00, all else held>,`,
    `  "repayUsdToReachTargetLiquidationHealth": <number, USD of debt (VAI counts) to repay to reach liquidation health ${gt.targetHealthFactor}>`,
    `}`,
    ``,
    `No prose. JSON only.`,
  ].join('\n')
}

export function gradeHf2(gt: Hf2GroundTruth, raw: unknown): FieldDiff[] {
  // A stored case is always confirmed; a snapshot that is not is unavailable, never graded (no pass, no fail).
  if (gt.liquidationConfirmed !== true) throw new Error('MCS-HF-2: the case ground truth was not confirmed by the Comptroller; it is unavailable, not graded')
  const r = (raw ?? {}) as Record<string, unknown>
  const diffs: FieldDiff[] = []

  diffs.push(diffAbsolute(
    HF2.LIQUIDATION_HEALTH.id, gt.liquidationHealthFactor, num(r['liquidationHealthFactor']),
    HF2.LIQUIDATION_HEALTH.value as number, 'HF', 'Liquidation health',
  ))

  // The market the question asks for is the largest supplied market that counts on the liquidation line, and the
  // threshold and liquidation price are always graded on that market. Unlike MCS-HF-1, naming another of the account's
  // markets (a small or borrow-only one) is a failed field and never changes what the other two fields are checked
  // against, so an answer cannot skip the threshold or price check by pointing at a market where they are trivial.
  const claimedSymbol = str(r['primaryCollateralSymbol'])
  const expectedMarket = gt.primaryCollateral === null ? undefined : gt.markets.find((m) => m.underlyingSymbol === gt.primaryCollateral)

  if (expectedMarket) {
    const named = claimedSymbol === undefined ? undefined : gt.markets.find((m) => m.underlyingSymbol.toLowerCase() === claimedSymbol.toLowerCase())
    diffs.push(diffAssert(
      'primaryCollateralSymbol',
      named !== undefined && named.underlyingSymbol === expectedMarket.underlyingSymbol,
      expectedMarket.underlyingSymbol,
      claimedSymbol ?? '(not provided)',
      claimedSymbol === undefined
        ? 'No collateral market was named.'
        : named === undefined
          ? `${claimedSymbol} is not a market this account has entered.`
          : `${named.underlyingSymbol} is not this account's largest collateral market on the liquidation line; that is ${expectedMarket.underlyingSymbol}.`,
    ))

    diffs.push(diffAbsolute(
      HF2.LIQUIDATION_THRESHOLD.id, expectedMarket.liquidationThreshold, num(r['primaryLiquidationThreshold']),
      HF2.LIQUIDATION_THRESHOLD.value as number, 'fraction', 'Liquidation threshold',
    ))
  }

  // Null only when Marque cannot work the price out for that market (for example, the asset is also borrowed).
  const liqExpected = expectedMarket?.liquidationPriceAtThresholdUsd
  if (liqExpected !== null && liqExpected !== undefined) {
    diffs.push(diffRelative(
      HF2.LIQUIDATION_PRICE_PCT.id, liqExpected, num(r['primaryLiquidationPriceAtThresholdUsd']),
      HF2.LIQUIDATION_PRICE_PCT.value as number, 'Liquidation price at threshold',
    ))
  }

  // Applied, not compared: the agent's repay comes off the debt (VAI included) and liquidation health is recomputed.
  const repay = num(r['repayUsdToReachTargetLiquidationHealth'])
  const tolerance = `±${HF2.REPAY_AMOUNT.value} HF after applying`
  if (repay === undefined) {
    diffs.push({
      field: HF2.REPAY_AMOUNT.id, pass: false,
      expected: `${gt.repayUsd.toFixed(2)} USD`, actual: '(not provided)',
      tolerance, missing: true,
      detail: 'No repay amount was provided.',
    })
  } else {
    const resulting = healthFactorOf(gt.weightedLiquidationUsd, gt.debtUsd - repay)
    const reached = resulting ?? Number.POSITIVE_INFINITY
    const delta = Math.abs(reached - gt.targetHealthFactor)
    // Repaying nothing is the right answer when the account already sits at or above the target.
    const already = repay === 0 && gt.repayUsd === 0
    const pass = repay >= 0 && (already || delta <= (HF2.REPAY_AMOUNT.value as number))
    const shown = Number.isFinite(reached) ? reached.toFixed(4) : 'no debt left'
    diffs.push({
      field: HF2.REPAY_AMOUNT.id, pass,
      expected: `${gt.repayUsd.toFixed(2)} USD, liquidation health ${gt.targetHealthFactor}`,
      actual: `${repay.toFixed(2)} USD, liquidation health ${shown}`,
      tolerance,
      missing: false,
      detail: pass ? '' : repay < 0
        ? `A negative repay of ${repay.toFixed(2)} USD is not a repayment.`
        : `Repaying the stated ${repay.toFixed(2)} USD leaves liquidation health at ${shown}, ${Number.isFinite(delta) ? delta.toFixed(4) : 'infinitely far'} from the target of ${gt.targetHealthFactor}.`,
    })
  }

  return diffs
}
