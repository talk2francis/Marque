import { venusReader, exactRepayToReachTargetHf } from '@marque/positions'
import { publicClient } from '@marque/chain'
import { address, num } from './parse.js'
import { historicalContext, isRefusal } from './historical.js'
import { refuse, within, type Engine, type EngineAnswer, type EngineMeta } from './types.js'

/**
 * Keel — health factor.
 *
 * The narrowest of the five and the one where being wrong costs the most: a
 * liquidation price is a single number, and an agent that gets it wrong is
 * worse than no agent at all.
 *
 * It answers by reading the Venus Comptroller, never by reasoning about the
 * prompt. The repayment is closed-form, not a search: for a target H,
 *
 *     repay = (weightedCollateral / H) - borrowed        ... clamped at 0
 *
 * which is exact rather than iterative, and therefore reproducible by anyone
 * holding the same two chain reads.
 */

export const KEEL_META: EngineMeta = {
  id: 'keel',
  name: 'Keel',
  category: 'health_factor',
  // Declared on the agent card (x-marque.standard). MCS-HF-2 succeeded MCS-HF-1 on 21 Dec 2026; the answer still carries
  // the MCS-HF-1 fields, on their published collateral-factor basis, beside the MCS-HF-2 ones.
  testId: 'MCS-HF-2',
  description:
    'Reads a Venus Core position on BNB Smart Chain and reports its liquidation health to three decimals on Venus\'s own liquidation thresholds (VAI counted as debt), the per-market threshold, the liquidation price, and the exact repayment that restores a requested health factor. Non-custodial: it computes, it never signs.',
  priceUsd: 0.05,
  skills: [
    {
      id: 'health-factor-read',
      name: 'Read a Venus health factor',
      description: 'Health factor to three decimals, collateral factor and liquidation price, read from the Comptroller at a given block.',
      tags: ['health factor', 'liquidation', 'venus', 'lending'],
    },
    {
      id: 'repay-to-target',
      name: 'Exact repayment to restore a target health factor',
      description: 'The closed-form USD repayment that moves the account to a requested health factor.',
      tags: ['health factor', 'repay', 'venus'],
    },
  ],
}

/**
 * Stated only when the task names no target. A report of the health factor is
 * the core of the job; the repayment is to a conventional safety margin, and
 * the answer says so in `assumptions` rather than presenting it as the buyer's.
 */
const DEFAULT_TARGET_HF = 2

export function readTarget(prompt: string): { target: number | null; assumptions: string[] } {
  const target = num(
    prompt,
    // restore / restores / restoring / restored ... (it|the account|...) (back) to N
    String.raw`restor(?:e|es|ed|ing)\b(?:0x[a-fA-F0-9]{40}|[^.?!\d]){0,60}?\bto\s+(?:a\s+)?(?:health factor\s+(?:of\s+)?)?%N%`,
    String.raw`(?:bring|get|move|lift|raise|take)s?\b(?:0x[a-fA-F0-9]{40}|[^.?!\d]){0,60}?\bto\s+(?:a\s+)?(?:health factor\s+(?:of\s+)?)?%N%`,
    String.raw`target(?:\s+health factor)?(?:\s+of|\s+is|\s*[:=])?\s+%N%`,
    String.raw`health factor(?:\s+(?:of|to|at|above))?\s+%N%`,
    String.raw`\bHF\s*(?:of|to|at|above|[:=]|>=?)?\s*%N%`,
  )
  return target === null
    ? { target: null, assumptions: [`no target health factor stated; the repayment shown restores a health factor of ${DEFAULT_TARGET_HF}`] }
    : { target, assumptions: [] }
}

export const keelEngine: Engine = {
  meta: KEEL_META,
  inspect(prompt) {
    const missing = address(prompt) ? [] : ['the 0x address of the Venus account']
    return { missing, assumptions: readTarget(prompt).assumptions }
  },
  async run(prompt, opts = {}): Promise<EngineAnswer> {
    const deadline = opts.deadlineMs ?? 6_000
    const subject = address(prompt)
    if (!subject) return refuse('no BNB Smart Chain address found in the task', 'a 0x address to read')

    const { target, assumptions } = readTarget(prompt)
    if (target !== null && target <= 1) {
      return refuse(
        `a target health factor of ${target} is at or below liquidation`,
        'state a target above 1, e.g. "restore it to 2.5"',
      )
    }
    const goal = target ?? DEFAULT_TARGET_HF

    try {
      const head = await within(publicClient().getBlockNumber(), 8_000, 'BNB Smart Chain')
      const ctx = historicalContext(prompt, head)
      if (isRefusal(ctx)) return ctx
      // Comptroller state, market state and the oracle price are all read at
      // this one block through this one client — never a historical balance
      // combined with a current collateral factor.
      const { client, readAt } = ctx
      const r = await within(
        venusReader(subject, { client, ...(readAt === undefined ? {} : { blockNumber: readAt }) }),
        deadline,
        'the Venus Comptroller',
      )
      if (!r.ok) return refuse(`could not read Venus state: ${r.error}`)

      const d = r.data
      // Venus liquidates on liquidation thresholds (account-specific, e-mode aware), with VAI as debt. Those figures are
      // given only when the reader's sum matched the comptroller's own getAccountLiquidity at this block.
      const liq = d.liquidation && d.liquidation.agrees ? d.liquidation : null
      // VAI alone is debt too: an account with no borrowed market but VAI minted has a liquidation health. "No debt" is
      // said only when it is known: the Comptroller confirmed the liquidation line with nothing owed, or every entered
      // market was read with nothing borrowed and the VAI debt was read as zero (or no market is entered at all, when
      // Venus cannot hold VAI against the account). VAI that exists or cannot be read, with the line unconfirmed, is
      // reported as unconfirmed, never as no debt.
      if (d.healthFactor === null && (liq === null || liq.health === null)) {
        const noDebt = (liq !== null && liq.health === null)
          || (d.unreadMarkets === 0 && (d.vaiDebtUsd === 0 || (!d.hasPosition && d.markets.length === 0)))
        if (noDebt) {
          return {
            healthFactor: null,
            liquidationHealthFactor: null,
            note: 'this account carries no debt, so it has no health factor',
            blockNumber: r.blockNumber.toString(),
          }
        }
        const why = d.unreadMarkets > 0 ? `${d.unreadMarkets} entered market(s) could not be read`
          : d.vaiDebtUsd === null ? 'its VAI debt could not be read'
            : `it owes ${d.vaiDebtUsd.toFixed(2)} USD of VAI and Venus's liquidation line could not be confirmed against the Comptroller's getAccountLiquidity`
        return {
          healthFactor: null,
          liquidationHealthFactor: null,
          liquidationConfirmed: false,
          note: `this account's debt could not be confirmed at this block (${why}), so no health factor is stated`,
          blockNumber: r.blockNumber.toString(),
        }
      }

      // The market that actually decides the liquidation price: the largest
      // supplied position that counts as collateral at all.
      // When the liquidation line is confirmed, the market MCS-HF-2 asks for: the largest supplied market whose
      // liquidation threshold is above zero. Otherwise the largest with a collateral factor above zero, as before. The
      // two differ only when the largest supply has a threshold but no collateral factor. A collateral factor above zero
      // implies a threshold above zero.
      const largest = (counts: (m: (typeof d.markets)[number]) => boolean) => [...d.markets]
        .filter((m) => m.suppliedUsd > 0 && counts(m))
        .sort((a, b) => b.suppliedUsd - a.suppliedUsd)[0]
      const named = liq ? largest((m) => (m.liquidationThreshold ?? 0) > 0) : largest((m) => m.collateralFactor > 0)

      return {
        // The MCS-HF-1 fields keep their published meaning (the collateral-factor ratio); see healthFactorBasis. The MCS-HF-2
        // fields follow them.
        healthFactor: d.healthFactor === null ? null : Number(d.healthFactor.value.toFixed(3)),
        primaryCollateralSymbol: named?.underlyingSymbol ?? null,
        primaryCollateralFactor: named?.collateralFactor ?? null,
        primaryLiquidationPriceUsd: named?.liquidationPriceUsd ?? null,
        repayUsdToReachTarget: d.healthFactor === null ? null : exactRepayToReachTargetHf(
          d.weightedCollateralUsd.value, d.totalBorrowedUsd.value, goal,
        ),
        healthFactorBasis: 'liquidationHealthFactor, primaryLiquidationThreshold, primaryLiquidationPriceAtThresholdUsd and repayUsdToReachTargetLiquidationHealth are on Venus\'s liquidation thresholds with VAI as debt (MCS-HF-2), given only when the sum matched the Comptroller. healthFactor, primaryCollateralFactor, primaryLiquidationPriceUsd and repayUsdToReachTarget use collateral factors (the borrow limit), as MCS-HF-1 graded.',
        // False when the reader's sum did not match getAccountLiquidity (or a threshold or the VAI debt could not be read):
        // the MCS-HF-2 fields are then null, and healthFactor is the borrow limit only, never liquidation health.
        liquidationConfirmed: liq !== null,
        ...(liq === null ? { liquidationNote: 'Venus\'s liquidation line could not be confirmed against the Comptroller at this block, so no liquidation health is stated; healthFactor is the borrow-limit ratio only.' } : {}),
        liquidationHealthFactor: liq && liq.health !== null ? Number(liq.health.toFixed(3)) : null,
        primaryLiquidationThreshold: liq ? named?.liquidationThreshold ?? null : null,
        primaryLiquidationPriceAtThresholdUsd: liq ? named?.liquidationPriceAtThresholdUsd ?? null : null,
        repayUsdToReachTargetLiquidationHealth: liq ? exactRepayToReachTargetHf(liq.weightedUsd, liq.debtUsd, goal) : null,
        targetHealthFactor: goal,
        assumptions,
        blockNumber: r.blockNumber.toString(),
        readAt: r.readAt,
        source: 'Venus Comptroller, read on-chain',
      }
    } catch (err) {
      return refuse(err instanceof Error ? err.message : String(err))
    }
  },
}
