import type { PositionsResponse, V3Position, VenusMarket } from './types'
import { lpAmounts } from './stress'

/**
 * Fixtures for the Positions tests. The figures are the UI pack's example wallet (PosAB) and live only in tests.
 */
export const BNB = 455.3
export const CAKE = 1.46
/** Liquidity of the example's two ranges, from the reference script (L1 and L2). */
export const L_WBNB = 3455.4265
export const L_CAKE = 7576.2371

export function base(over: Partial<PositionsResponse> = {}): PositionsResponse {
  return {
    address: '0x00000000000000000000000000000000000000a1',
    chainId: 56,
    blockNumber: '1000',
    readAt: '2026-12-20T12:00:00Z',
    elapsedMs: 900,
    pancakeV3: { ok: true, error: null, emptyPositions: 0, positions: [] },
    venus: { ok: true, error: null, hasPosition: false, healthFactor: null, weightedCollateralUsd: 0, totalBorrowedUsd: 0, markets: [] },
    spot: { ok: true, totalValueUsd: 0, idleStableUsd: 0, balances: [{ symbol: 'BNB', amount: 0, priceUsd: BNB, valueUsd: 0 }] },
    bestYield: null,
    ...over,
  }
}

export const market = (symbol: string, priceUsd: number, suppliedUsd: number, borrowedUsd: number, cf = 0.8, lt: number | null = cf): VenusMarket => ({
  symbol, collateralFactor: cf, priceUsd, suppliedUsd, borrowedUsd, liquidationPriceUsd: null, pctDropToLiquidation: null, liquidationThreshold: lt,
  effectiveCollateralFactor: cf,
})

/** The comptroller's answer for a set of markets, as the reader returns it when its threshold sum agrees. */
export function confirmed(markets: VenusMarket[], agrees = true, vaiUsd = 0, weight: 'liquidationThreshold' | 'effectiveCollateralFactor' = 'liquidationThreshold'): NonNullable<PositionsResponse['venus']['liquidation']> {
  const weightedUsd = markets.reduce((t, m) => t + m.suppliedUsd * (m[weight] ?? 0), 0)
  const debtUsd = markets.reduce((t, m) => t + m.borrowedUsd, 0) + vaiUsd
  return { weightedUsd, debtUsd, health: debtUsd > 0 ? weightedUsd / debtUsd : null, chainExcessUsd: weightedUsd - debtUsd, agrees }
}

/**
 * 4.20 BNB and 1,200 USDT supplied at a collateral factor and liquidation threshold of 0.8, `borrowed` USDT owed, with
 * the comptroller's answer agreeing. Reader figures included.
 */
export function venus(borrowed: number): PositionsResponse['venus'] {
  const bnb = market('BNB', BNB, 4.2 * BNB, 0)
  const usdt = market('USDT', 1, 1200, borrowed)
  const weighted = bnb.suppliedUsd * bnb.collateralFactor + usdt.suppliedUsd * usdt.collateralFactor
  // The chain reader's own figures (packages/positions/src/venus.ts): only BNB moves, the rest is held.
  const liq = (borrowed - usdt.suppliedUsd * usdt.collateralFactor) / (4.2 * bnb.collateralFactor)
  if (liq > 0) { bnb.liquidationPriceUsd = liq; bnb.pctDropToLiquidation = ((BNB - liq) / BNB) * 100 }
  return {
    ok: true, error: null, hasPosition: true, healthFactor: Math.round((weighted / borrowed) * 1000) / 1000,
    weightedCollateralUsd: weighted, totalBorrowedUsd: borrowed, markets: [bnb, usdt],
    unreadMarkets: 0, liquidation: confirmed([bnb, usdt]),
  }
}

/** A range as the API returns it, in the pool's real orientation (USDT is token0 on BSC, so prices are inverted). */
export function usdtFirstRange(tokenId: string, other: string, L: number, lowUsd: number, highUsd: number, nowUsd: number): V3Position {
  // In dollars-per-token orientation the token is token0 and USDT token1; flip to the pool's order.
  const r = lpAmounts(L, lowUsd, highUsd, nowUsd)
  const inRange = nowUsd > lowUsd && nowUsd < highUsd
  return {
    tokenId, pair: `USDT/${other}`, fee: 2500, inRange,
    priceLower: 1 / highUsd, priceUpper: 1 / lowUsd, priceCurrent: 1 / nowUsd, priceUnit: `${other}/USDT`,
    pctToLower: 0, pctToUpper: 0, rangePosition: inRange ? 1 - (nowUsd - lowUsd) / (highUsd - lowUsd) : nowUsd <= lowUsd ? 1 : 0,
    amount0: r.y, amount1: r.x, token0: 'USDT', token1: other, fees0: 0, fees1: 0,
  }
}

/** A range with the volatile token first (token1 is the dollar). */
export function tokenFirstRange(tokenId: string, other: string, L: number, lowUsd: number, highUsd: number, nowUsd: number): V3Position {
  const r = lpAmounts(L, lowUsd, highUsd, nowUsd)
  const inRange = nowUsd > lowUsd && nowUsd < highUsd
  return {
    tokenId, pair: `${other}/USDT`, fee: 500, inRange,
    priceLower: lowUsd, priceUpper: highUsd, priceCurrent: nowUsd, priceUnit: `USDT/${other}`,
    pctToLower: 0, pctToUpper: 0, rangePosition: 0.5,
    amount0: r.x, amount1: r.y, token0: other, token1: 'USDT', fees0: 0, fees1: 0,
  }
}

export function idle(usd: number, breakEvenUsd: number | null): Pick<PositionsResponse, 'spot' | 'bestYield'> {
  return {
    spot: { ok: true, totalValueUsd: usd, idleStableUsd: usd, balances: [
      { symbol: 'BNB', amount: 0, priceUsd: BNB, valueUsd: 0 },
      { symbol: 'USDC', amount: usd, priceUsd: 1, valueUsd: usd },
    ] },
    bestYield: { protocol: 'venus', asset: 'USDC', netAprPct: 2.64, grossAprPct: 2.66, breakEvenUsd },
  }
}
