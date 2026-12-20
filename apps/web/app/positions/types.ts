/**
 * The response of GET /api/v1/positions/<address> (apps/web/app/api/v1/positions/[address]/route.ts), as the
 * Positions page reads it. Every figure is read from BNB Chain at one block; a reader that failed says so in its
 * own `ok` and `error` instead of returning zeros.
 */
export interface V3Position {
  tokenId: string
  pair: string
  fee: number
  inRange: boolean
  priceLower: number
  priceUpper: number
  /** Price of token0 in token1, human units. */
  priceCurrent: number
  priceUnit: string
  pctToLower: number
  pctToUpper: number
  /** Where the current tick sits inside the range, 0 to 1, in tick order. */
  rangePosition: number
  amount0: number
  amount1: number
  token0: string
  token1: string
  fees0: number
  fees1: number
}

export interface VenusMarket {
  symbol: string
  collateralFactor: number
  priceUsd: number
  suppliedUsd: number
  borrowedUsd: number
  liquidationPriceUsd: number | null
  pctDropToLiquidation: number | null
}

export interface SpotBalance {
  symbol: string
  amount: number
  priceUsd: number | null
  valueUsd: number | null
}

export interface BestYield {
  protocol: string
  asset: string
  netAprPct: number
  grossAprPct: number
  /** Null when the JSON carried Infinity (a move never pays for itself). */
  breakEvenUsd: number | null
}

export interface PositionsResponse {
  address: string
  chainId?: number
  blockNumber: string
  readAt: string
  elapsedMs: number
  pancakeV3: { ok: boolean; error: string | null; emptyPositions: number; positions: V3Position[] }
  venus: {
    ok: boolean
    error: string | null
    hasPosition: boolean
    healthFactor: number | null
    weightedCollateralUsd: number
    totalBorrowedUsd: number
    markets: VenusMarket[]
  }
  spot: { ok: boolean; totalValueUsd: number; idleStableUsd: number; balances: SpotBalance[] }
  bestYield: BestYield | null
  error?: string
  detail?: string
}

/**
 * Token approvals (UI pack 4.6). There is no reader yet: one would need a paid indexer, which is a hard gate, so
 * the page always passes null today and shows no approvals row, clause or step. The shape is here so a reader can
 * be added later without reworking the grouping.
 */
export interface ApprovalRow {
  token: string
  spender: string
  spenderName: string | null
  verified: boolean
  unlimited: boolean
  amount: number | null
  linkedToPosition: boolean
}
export type Approvals = ApprovalRow[] | null
