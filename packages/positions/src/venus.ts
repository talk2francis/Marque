import type { Address, PublicClient } from 'viem'
import { publicClient } from '@marque/chain'
import {
  BSC_ADDRESSES, erc20MetaAbi, vaiControllerAbi, venusAccountRiskAbi, venusComptrollerAbi, venusOracleAbi, VENUS_WEIGHT, vTokenAbi,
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
  /**
   * The market-wide collateral factor from markets(vToken), 0..1: the borrow-limit weight, kept with its original
   * meaning because stored MCS-HF-1 ground truth and its grading use it. It is not where Venus liquidates; see
   * `liquidationThreshold`, and `effectiveCollateralFactor` for this account's own borrow-limit weight.
   */
  collateralFactor: number
  priceUsd: number

  /** Underlying units supplied, and their USD value. */
  supplied: number
  suppliedUsd: number
  /** Underlying units borrowed, and their USD value. */
  borrowed: number
  borrowedUsd: number

  /**
   * Price at which this asset alone would push `healthFactor` (the collateral-factor ratio) to 1.0, holding every
   * other position constant. Original meaning kept for stored MCS-HF-1 ground truth: this is where the borrow limit
   * is used up, not where Venus liquidates (see `liquidationPriceAtThresholdUsd`). Null when the asset is not
   * collateral here, or when no price can push the account under.
   */
  liquidationPriceUsd: number | null
  pctDropToLiquidation: number | null
  /**
   * This account's liquidation threshold for the market, 0..1, from getEffectiveLtvFactor(account, vToken, 1), so an
   * e-mode pool's own value applies. Null when it could not be read (for example at a block before the method existed).
   * Versioned note: on 20 Dec 2026 (one release, Marque #106) this held the market-wide value from markets(vToken);
   * since 21 Dec it holds the account's effective value, which is the same outside e-mode.
   */
  liquidationThreshold: number | null
  /** This account's collateral factor for the market (borrow-limit weight), getEffectiveLtvFactor(account, vToken, 0). */
  effectiveCollateralFactor: number | null
  /**
   * Price at which this asset alone would bring liquidation health (`liquidation.health`) to 1.00, holding every other
   * position constant: Venus's own liquidation line. Null when a threshold is unread, the asset is not collateral
   * here, or no price can bring the account under.
   */
  liquidationPriceAtThresholdUsd: number | null
  pctDropToThresholdLiquidation: number | null
}

/**
 * One weighting of the account with the comptroller's own total beside it. `agrees` is true only when our sum minus
 * debt matches the comptroller to within a cent (or 0.01%) and every market was read, which also catches any rule this
 * reader does not model.
 */
export interface VenusWeighted {
  weightedUsd: number
  /** Debt the comptroller counts: every borrowed market plus VAI minted against the account. */
  debtUsd: number
  /** weightedUsd / debtUsd; null with no debt. */
  health: number | null
  /** The comptroller's liquidity minus shortfall, in USD. */
  chainExcessUsd: number
  agrees: boolean
}
/** Liquidation health: effective liquidation thresholds, checked against getAccountLiquidity. Venus liquidates below 1.00. */
export type VenusLiquidation = VenusWeighted
/** Borrowing capacity: effective collateral factors, checked against getBorrowingPower. Under 1.00 no new borrowing. */
export type VenusBorrowCapacity = VenusWeighted

export interface VenusAccount {
  address: Address
  markets: VenusMarket[]
  /** Collateral value weighted by each market's market-wide collateral factor (original meaning, see healthFactor). */
  weightedCollateralUsd: Q
  /** Borrowed markets only; VAI debt is in `vaiDebtUsd` and in the two weighted totals below. */
  totalBorrowedUsd: Q
  /**
   * weightedCollateral / totalBorrowed, to 3dp: the collateral-factor ratio, kept with its original meaning because
   * stored MCS-HF-1 results were graded on it. It is the borrow-limit ratio, not Venus's liquidation health: for that
   * read `liquidation.health`, and `borrowCapacity.health` for this account's own borrow-limit ratio.
   * Null when nothing is borrowed: an account with no debt has no health factor.
   */
  healthFactor: Q | null
  hasPosition: boolean
  /** Entered markets dropped because a read for them failed. Above 0, the totals above are incomplete. */
  unreadMarkets: number
  /** VAI minted against the account, in USD (getVAIRepayAmount); null when it could not be read. */
  vaiDebtUsd: number | null
  /** Null when a threshold, the VAI debt or getAccountLiquidity could not be read. */
  liquidation: VenusLiquidation | null
  /** Null when a collateral factor, the VAI debt or getBorrowingPower could not be read. */
  borrowCapacity: VenusBorrowCapacity | null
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

/** Which line a loan is read on. */
export type VenusHealthBasis = 'liquidation' | 'borrow-limit'

/**
 * The health a loan is read on (MCS-HF-2, 21 Dec 2026): Venus's liquidation line (each market's liquidation threshold
 * for this account, VAI as debt) when the reader's sum agreed with the Comptroller's getAccountLiquidity; otherwise the
 * market-wide collateral-factor ratio (`healthFactor`, borrowed markets only), named as the borrow limit so it is never
 * shown as the liquidation line. Pure; every number comes from the one reading.
 */
export interface VenusHealthView {
  basis: VenusHealthBasis
  weightedUsd: number
  debtUsd: number
  /** Unrounded; null with no debt. */
  health: number | null
  /** The weight one market's supply carries on this basis. */
  weightOf: (m: VenusMarket) => number
  /** Where this asset alone brings this basis's health to 1.00; null when it cannot. */
  liquidationPriceOf: (m: VenusMarket) => number | null
}

export function venusHealth(a: Pick<VenusAccount, 'liquidation' | 'weightedCollateralUsd' | 'totalBorrowedUsd' | 'healthFactor'>): VenusHealthView {
  const l = a.liquidation
  if (l && l.agrees) {
    return {
      basis: 'liquidation', weightedUsd: l.weightedUsd, debtUsd: l.debtUsd, health: l.health,
      weightOf: (m) => m.liquidationThreshold ?? 0, liquidationPriceOf: (m) => m.liquidationPriceAtThresholdUsd,
    }
  }
  return {
    basis: 'borrow-limit', weightedUsd: a.weightedCollateralUsd.value, debtUsd: a.totalBorrowedUsd.value,
    health: a.healthFactor?.value ?? null,
    weightOf: (m) => m.collateralFactor, liquidationPriceOf: (m) => m.liquidationPriceUsd,
  }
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
      vaiDebtUsd: null,
      liquidation: null,
      borrowCapacity: null,
    }, ctx)
  }

  // These calls share the same pinned block and do not depend on one another.
  // Starting them together avoids five network round trips without changing a value.
  const risk = (strategy: number) => client.multicall({
    contracts: assetsIn.map(v => ({ address: comptroller, abi: venusAccountRiskAbi, functionName: 'getEffectiveLtvFactor', args: [account, v, strategy] })),
    allowFailure: true, blockNumber,
  }).catch(() => assetsIn.map(() => ({ status: 'failure' as const })))
  const [snapshots, marketInfos, prices, vSymbols, underlyings, ltFactors, cfFactors, accountLiquidity, borrowingPower, vaiDebtRaw] = await Promise.all([
    client.multicall({ contracts: assetsIn.map(v => ({ address: v, abi: vTokenAbi, functionName: 'getAccountSnapshot', args: [account] })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: comptroller, abi: venusComptrollerAbi, functionName: 'markets', args: [v] })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: oracle, abi: venusOracleAbi, functionName: 'getUnderlyingPrice', args: [v] })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: v, abi: vTokenAbi, functionName: 'symbol' })), allowFailure: true, blockNumber }),
    client.multicall({ contracts: assetsIn.map(v => ({ address: v, abi: vTokenAbi, functionName: 'underlying' })), allowFailure: true, blockNumber }),
    // Additive reads (account-specific weights, the comptroller's two totals, VAI debt); a failure leaves every
    // figure above unchanged and only empties the two weighted totals.
    risk(VENUS_WEIGHT.LIQUIDATION_THRESHOLD),
    risk(VENUS_WEIGHT.COLLATERAL_FACTOR),
    client.readContract({ address: comptroller, abi: venusComptrollerAbi, functionName: 'getAccountLiquidity', args: [account], blockNumber })
      .catch(() => null),
    client.readContract({ address: comptroller, abi: venusAccountRiskAbi, functionName: 'getBorrowingPower', args: [account], blockNumber })
      .catch(() => null),
    vaiDebtOf(client, comptroller, account, blockNumber),
  ]) as unknown as [
    Array<MulticallResult<readonly [bigint, bigint, bigint, bigint]>>,
    Array<MulticallResult<readonly [boolean, bigint, boolean]>>,
    Array<MulticallResult<bigint>>, Array<MulticallResult<string>>, Array<MulticallResult<Address>>,
    Array<MulticallResult<bigint>>, Array<MulticallResult<bigint>>,
    readonly [bigint, bigint, bigint] | null,
    readonly [bigint, bigint, bigint] | null,
    bigint | null,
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
    const lt = ltFactors[i], cf = cfFactors[i]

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
      liquidationThreshold: lt?.status === 'success' && typeof lt.result === 'bigint' ? Number(lt.result) / Number(WAD) : null,
      effectiveCollateralFactor: cf?.status === 'success' && typeof cf.result === 'bigint' ? Number(cf.result) / Number(WAD) : null,
      liquidationPriceAtThresholdUsd: null,
      pctDropToThresholdLiquidation: null,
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
  const vaiDebtUsd = vaiDebtRaw === null ? null : Number(vaiDebtRaw) / Number(WAD)
  const debtUsd = vaiDebtUsd === null ? null : totalBorrowedUsd + vaiDebtUsd
  const liquidation = debtUsd === null ? null : weightedOf(markets.map((m) => ({ suppliedUsd: m.suppliedUsd, weight: m.liquidationThreshold })), debtUsd, unreadMarkets, accountLiquidity)
  const borrowCapacity = debtUsd === null ? null : weightedOf(markets.map((m) => ({ suppliedUsd: m.suppliedUsd, weight: m.effectiveCollateralFactor })), debtUsd, unreadMarkets, borrowingPower)

  // Venus's own liquidation line per market: where this asset alone brings liquidation health to 1.00.
  if (liquidation && debtUsd !== null && debtUsd > 0) {
    for (const m of markets) {
      const t = m.liquidationThreshold
      if (t === null || t <= 0 || m.supplied <= 0) continue
      const other = liquidation.weightedUsd - m.suppliedUsd * t
      const price = (debtUsd - other) / (m.supplied * t)
      if (price <= 0) continue
      m.liquidationPriceAtThresholdUsd = price
      m.pctDropToThresholdLiquidation = ((m.priceUsd - price) / m.priceUsd) * 100
    }
  }

  return ok({
    address: account,
    markets,
    weightedCollateralUsd: onchain(weightedCollateralUsd, 'USD'),
    totalBorrowedUsd: onchain(totalBorrowedUsd, 'USD'),
    healthFactor: hf === null ? null : onchain(round3(hf), 'HF'),
    hasPosition: markets.some((m) => m.supplied > 0 || m.borrowed > 0),
    unreadMarkets,
    vaiDebtUsd,
    liquidation,
    borrowCapacity,
  }, ctx)
}

/** VAI minted against the account, raw 1e18 USD; 0 when Venus has no VAI controller; null when unreadable. */
async function vaiDebtOf(client: PublicClient, comptroller: Address, account: Address, blockNumber: bigint): Promise<bigint | null> {
  try {
    const vai = await client.readContract({ address: comptroller, abi: venusAccountRiskAbi, functionName: 'vaiController', blockNumber })
    if (/^0x0{40}$/i.test(vai)) return 0n
    return await client.readContract({ address: vai, abi: vaiControllerAbi, functionName: 'getVAIRepayAmount', args: [account], blockNumber })
  } catch {
    return null
  }
}

/**
 * One weighting of the account (liquidation thresholds or collateral factors), checked against the comptroller's own
 * total for it (getAccountLiquidity or getBorrowingPower). Null when a weight or the comptroller's answer is missing.
 */
export function weightedOf(
  markets: ReadonlyArray<{ suppliedUsd: number; weight: number | null }>,
  debtUsd: number,
  unreadMarkets: number,
  chain: readonly [bigint, bigint, bigint] | null,
): VenusWeighted | null {
  if (!chain || chain[0] !== 0n) return null
  if (markets.some((m) => m.weight === null)) return null
  const weightedUsd = markets.reduce((t, m) => t + m.suppliedUsd * (m.weight ?? 0), 0)
  const chainExcessUsd = (Number(chain[1]) - Number(chain[2])) / Number(WAD)
  const ours = weightedUsd - debtUsd
  const agrees = unreadMarkets === 0 && Math.abs(ours - chainExcessUsd) <= Math.max(0.01, Math.abs(chainExcessUsd) * 1e-4)
  return { weightedUsd, debtUsd, health: healthFactorOf(weightedUsd, debtUsd), chainExcessUsd, agrees }
}
