import type { Address, PublicClient } from 'viem'
import { publicClient } from '@marque/chain'
import {
  BSC_ADDRESSES, erc20MetaAbi, venusComptrollerAbi, venusMarketLimitsAbi, venusOracleAbi, vTokenAbi,
} from './abis.js'
import { onchain, ok, fail, type Q, type ReaderResult, type ReadContext } from './provenance.js'

/**
 * Venus Core health-factor reader.
 *
 * The Health Factor category lives or dies on this file: MCS-HF-1 asserts the
 * health factor to three decimals and the exact repay amount to restore a
 * target, with a tolerance of 0.005. An agent that gets a user's liquidation
 * price wrong is worse than no agent, so every number here is derived from
 * chain state and nothing is approximated.
 *
 * Venus follows Compound's conventions:
 *  - `getUnderlyingPrice` is scaled to 1e(36 - underlyingDecimals);
 *  - a vToken balance converts to underlying via `exchangeRateMantissa` / 1e18;
 *  - `collateralFactorMantissa` is 1e18-scaled.
 */

const WAD = 10n ** 18n

export interface VenusMarket {
  vToken: Address
  symbol: string
  underlying: Address | null
  underlyingSymbol: string
  underlyingDecimals: number
  /** Fraction of this asset's value that counts as collateral, 0..1. */
  collateralFactor: number
  priceUsd: number

  /** Underlying units supplied, and their USD value. */
  supplied: number
  suppliedUsd: number
  /** Underlying units borrowed, and their USD value. */
  borrowed: number
  borrowedUsd: number

  /**
   * Price at which this asset alone would push the account to HF 1.0, holding
   * every other position constant. Null when the asset is not collateral here,
   * or when no price can push the account under (nothing borrowed against it).
   */
  liquidationPriceUsd: number | null
  pctDropToLiquidation: number | null
  /**
   * Fraction of this asset's value counted before Venus can liquidate, 0..1, from the comptroller's current market
   * record; null when that record could not be read. Since Venus added liquidation thresholds to the core pool it can
   * sit above `collateralFactor` (the borrow limit). Informational: nothing above uses it.
   */
  liquidationThreshold: number | null
}

/**
 * The account weighted by liquidation thresholds instead of collateral factors, with the comptroller's own answer
 * beside it. `agrees` is true only when our sum minus debt matches getAccountLiquidity to within a cent (or 0.01%),
 * which also catches any rule this reader does not model (an e-mode pool, a market it could not read).
 */
export interface VenusLiquidation {
  weightedUsd: number
  /** weightedUsd / totalBorrowed; null with no debt. */
  health: number | null
  /** getAccountLiquidity: liquidity minus shortfall, in USD. */
  chainExcessUsd: number
  agrees: boolean
}

export interface VenusAccount {
  address: Address
  markets: VenusMarket[]
  /** Collateral value already weighted by each market's collateral factor. */
  weightedCollateralUsd: Q
  totalBorrowedUsd: Q
  /**
   * weightedCollateral / totalBorrowed, to 3dp.
   * Null when nothing is borrowed — an account with no debt has no health
   * factor, and rendering "Infinity" or a placeholder would be a fabrication.
   */
  healthFactor: Q | null
  hasPosition: boolean
  /** Entered markets dropped because a read for them failed. Above 0, the totals above are incomplete. */
  unreadMarkets: number
  /** Null when a liquidation threshold or the comptroller's account liquidity could not be read. */
  liquidation: VenusLiquidation | null
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

/**
 * The exact repayment, in USD of debt, that moves an account to `target`.
 *
 * Closed form. Repaying reduces borrows and leaves weighted collateral
 * untouched, so from HF = C / B:
 *
 *     target = C / (B - R)   =>   R = B - C / target
 *
 * Returns 0 when the account is already at or above the target, and caps at B
 * because you cannot repay more than you owe.
 */
export function exactRepayToReachTargetHf(
  weightedCollateralUsd: number,
  totalBorrowedUsd: number,
  target: number,
): number {
  if (target <= 0) throw new Error('target health factor must be positive')
  if (totalBorrowedUsd <= 0) return 0
  const repay = totalBorrowedUsd - weightedCollateralUsd / target
  if (repay <= 0) return 0
  return Math.min(repay, totalBorrowedUsd)
}

/** HF for a given collateral/borrow pair. Null when there is no debt. */
export function healthFactorOf(
  weightedCollateralUsd: number,
  totalBorrowedUsd: number,
): number | null {
  if (totalBorrowedUsd <= 0) return null
  return weightedCollateralUsd / totalBorrowedUsd
}

interface MulticallResult<T> {
  status: 'success' | 'failure'
  result?: T
  error?: Error
}

export async function venusReader(
  account: Address,
  opts: { client?: PublicClient; blockNumber?: bigint } = {},
): Promise<ReaderResult<VenusAccount>> {
  const client = opts.client ?? publicClient()
  const blockNumber = opts.blockNumber ?? (await client.getBlockNumber())
  const ctx: ReadContext = { blockNumber, readAt: new Date().toISOString(), chainId: 56 }
  const comptroller = BSC_ADDRESSES.venusComptroller as Address

  let assetsIn: readonly Address[]
  let oracle: Address
  try {
    // Both reads use the supplied block and can share one transport batch.
    ;[assetsIn, oracle] = await Promise.all([
      client.readContract({ address: comptroller, abi: venusComptrollerAbi, functionName: 'getAssetsIn', args: [account], blockNumber }),
      client.readContract({ address: comptroller, abi: venusComptrollerAbi, functionName: 'oracle', blockNumber })
        .catch(() => BSC_ADDRESSES.venusOracle as Address),
    ])
  } catch (err) {
    return fail('comptroller_unreadable', ctx, err instanceof Error ? err.message : String(err))
  }

  if (assetsIn.length === 0) {
    return ok({
      address: account,
      markets: [],
      weightedCollateralUsd: onchain(0, 'USD'),
      totalBorrowedUsd: onchain(0, 'USD'),
      healthFactor: null,
      hasPosition: false,
      unreadMarkets: 0,
      liquidation: null,
    }, ctx)
  }

  // These calls share the same pinned block and do not depend on one another.
  // Starting them together avoids five network round trips without changing a value.
  const [snapshots, marketInfos, prices, vSymbols, underlyings, limits, accountLiquidity] = await Promise.all([
    client.multicall({ contracts: assetsIn.map(v => ({ address: v, abi: vTokenAbi, functionName: 'getAccountSnapshot', args: [account] })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: comptroller, abi: venusComptrollerAbi, functionName: 'markets', args: [v] })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: oracle, abi: venusOracleAbi, functionName: 'getUnderlyingPrice', args: [v] })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: v, abi: vTokenAbi, functionName: 'symbol' })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: v, abi: vTokenAbi, functionName: 'underlying' })), allowFailure: true, blockNumber }),
    // Additive reads for the liquidation threshold; a failure leaves every figure above unchanged.
    client.multicall({ contracts: assetsIn.map(v => ({ address: comptroller, abi: venusMarketLimitsAbi, functionName: 'markets', args: [v] })), allowFailure: true, blockNumber })
      .catch(() => assetsIn.map(() => ({ status: 'failure' as const }))),
    client.readContract({ address: comptroller, abi: venusComptrollerAbi, functionName: 'getAccountLiquidity', args: [account], blockNumber })
      .catch(() => null),
  ]) as unknown as [
    Array<MulticallResult<readonly [bigint, bigint, bigint, bigint]>>,
    Array<MulticallResult<readonly [boolean, bigint, boolean]>>,
    Array<MulticallResult<bigint>>, Array<MulticallResult<string>>, Array<MulticallResult<Address>>,
    Array<MulticallResult<readonly [boolean, bigint, boolean, bigint, bigint, bigint, boolean]>>,
    readonly [bigint, bigint, bigint] | null,
  ]

  // vBNB has no underlying(). Metadata for all other markets is independent too.
  const [underlyingDecimals, underlyingSymbols] = await Promise.all([
    Promise.all(assetsIn.map(async (_, i) => {
      const u = underlyings[i]
      if (!u || u.status !== 'success' || !u.result) return 18
      return client.readContract({ address: u.result, abi: erc20MetaAbi, functionName: 'decimals', blockNumber }).then(Number).catch(() => 18)
    })),
    Promise.all(assetsIn.map(async (_, i) => {
      const u = underlyings[i]
      if (!u || u.status !== 'success' || !u.result) return 'BNB'
      return client.readContract({ address: u.result, abi: erc20MetaAbi, functionName: 'symbol', blockNumber }).then(String).catch(() => '???')
    })),
  ])

  const markets: VenusMarket[] = []
  let weightedCollateralUsd = 0
  let totalBorrowedUsd = 0
  let unreadMarkets = 0

  for (let i = 0; i < assetsIn.length; i++) {
    const vToken = assetsIn[i]
    const snap = snapshots[i]
    const info = marketInfos[i]
    const price = prices[i]
    if (!vToken || snap?.status !== 'success' || !snap.result) { unreadMarkets++; continue }
    if (info?.status !== 'success' || !info.result) { unreadMarkets++; continue }
    if (price?.status !== 'success' || price.result === undefined) { unreadMarkets++; continue }
    const limit = limits[i]

    const [, vTokenBalance, borrowBalance, exchangeRate] = snap.result
    const [, collateralFactorMantissa] = info.result
    const decimals = underlyingDecimals[i] ?? 18

    // Compound convention: price is 1e(36 - decimals), so dividing by that
    // scale and by the token's own scale yields plain USD.
    const priceScale = 10 ** (36 - decimals)
    const priceUsd = Number(price.result) / priceScale

    const suppliedRaw = (vTokenBalance * exchangeRate) / WAD
    const supplied = Number(suppliedRaw) / 10 ** decimals
    const borrowed = Number(borrowBalance) / 10 ** decimals

    const collateralFactor = Number(collateralFactorMantissa) / Number(WAD)
    const suppliedUsd = supplied * priceUsd
    const borrowedUsd = borrowed * priceUsd

    weightedCollateralUsd += suppliedUsd * collateralFactor
    totalBorrowedUsd += borrowedUsd

    markets.push({
      vToken,
      symbol: vSymbols[i]?.status === 'success' ? String(vSymbols[i]?.result) : 'v???',
      underlying: underlyings[i]?.status === 'success' ? (underlyings[i]?.result ?? null) : null,
      underlyingSymbol: underlyingSymbols[i] ?? '???',
      underlyingDecimals: decimals,
      collateralFactor,
      priceUsd,
      supplied,
      suppliedUsd,
      borrowed,
      borrowedUsd,
      liquidationPriceUsd: null,
      pctDropToLiquidation: null,
      liquidationThreshold: limit?.status === 'success' && typeof limit.result?.[3] === 'bigint' ? Number(limit.result[3]) / Number(WAD) : null,
    })
  }

  // Second pass: a liquidation price can only be computed once the totals for
  // every other market are known.
  for (const m of markets) {
    const contribution = m.suppliedUsd * m.collateralFactor
    const otherCollateral = weightedCollateralUsd - contribution
    if (m.supplied <= 0 || m.collateralFactor <= 0 || totalBorrowedUsd <= 0) continue

    // HF hits 1 when otherCollateral + supplied * CF * price == totalBorrowed.
    const liqPrice = (totalBorrowedUsd - otherCollateral) / (m.supplied * m.collateralFactor)
    if (liqPrice <= 0) continue // other collateral alone already covers the debt
    m.liquidationPriceUsd = liqPrice
    m.pctDropToLiquidation = ((m.priceUsd - liqPrice) / m.priceUsd) * 100
  }

  const hf = healthFactorOf(weightedCollateralUsd, totalBorrowedUsd)
  const liquidation = liquidationOf(markets, totalBorrowedUsd, unreadMarkets, accountLiquidity)

  return ok({
    address: account,
    markets,
    weightedCollateralUsd: onchain(weightedCollateralUsd, 'USD'),
    totalBorrowedUsd: onchain(totalBorrowedUsd, 'USD'),
    healthFactor: hf === null ? null : onchain(round3(hf), 'HF'),
    hasPosition: markets.some((m) => m.supplied > 0 || m.borrowed > 0),
    unreadMarkets,
    liquidation,
  }, ctx)
}

/** The liquidation-threshold view of an account, checked against the comptroller's getAccountLiquidity. */
export function liquidationOf(
  markets: ReadonlyArray<Pick<VenusMarket, 'suppliedUsd' | 'liquidationThreshold'>>,
  totalBorrowedUsd: number,
  unreadMarkets: number,
  accountLiquidity: readonly [bigint, bigint, bigint] | null,
): VenusLiquidation | null {
  if (!accountLiquidity || accountLiquidity[0] !== 0n) return null
  if (markets.some((m) => m.liquidationThreshold === null)) return null
  const weightedUsd = markets.reduce((t, m) => t + m.suppliedUsd * (m.liquidationThreshold ?? 0), 0)
  const chainExcessUsd = (Number(accountLiquidity[1]) - Number(accountLiquidity[2])) / Number(WAD)
  const ours = weightedUsd - totalBorrowedUsd
  const agrees = unreadMarkets === 0 && Math.abs(ours - chainExcessUsd) <= Math.max(0.01, Math.abs(chainExcessUsd) * 1e-4)
  return { weightedUsd, health: healthFactorOf(weightedUsd, totalBorrowedUsd), chainExcessUsd, agrees }
}
