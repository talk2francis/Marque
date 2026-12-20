import { describe, expect, it } from 'vitest'
import { DUST_USD, LOAN_LINE, exactRepayToReachTargetHf } from '@marque/positions'
import {
  at, chartGeometry, hfAt, liquidationK, liquidationPreset, lpAmounts, lpLiquidity, lpModel, lpValue, knownPrices, movesWithBnb,
  pctOfX, repayToTarget, stressModel, venusModel, xOfPct, TARGET_HF,
} from './stress'
import { BNB, CAKE, L_CAKE, L_WBNB, base, tokenFirstRange, usdtFirstRange, venus } from './test-fixtures'

describe('PancakeSwap v3 range maths', () => {
  it('values the example WBNB range at $3,240 at $455.30', () => {
    expect(lpValue(L_WBNB, 430, 470, BNB)).toBeCloseTo(3240, 0)
  })
  it('holds 589 CAKE and nothing else below $1.55', () => {
    const r = lpAmounts(L_CAKE, 1.55, 1.9, CAKE)
    expect(Math.round(r.x)).toBe(589)
    expect(r.y).toBe(0)
    expect(r.inRange).toBe(false)
  })
  it('holds only the dollar side above the range', () => {
    const r = lpAmounts(L_CAKE, 1.55, 1.9, 2)
    expect(r.x).toBe(0)
    expect(r.y).toBeCloseTo(L_CAKE * (Math.sqrt(1.9) - Math.sqrt(1.55)), 9)
  })
  it('works the liquidity back from the amounts, in range and out of it', () => {
    for (const p of [BNB, 420, 480]) {
      const r = lpAmounts(L_WBNB, 430, 470, p)
      expect(lpLiquidity(r.x, r.y, 430, 470, p)).toBeCloseTo(L_WBNB, 6)
    }
  })
  it('values a range the same whichever token the pool puts first', () => {
    const flipped = usdtFirstRange('1', 'WBNB', L_WBNB, 430, 470, BNB)
    const straight = tokenFirstRange('2', 'WBNB', L_WBNB, 430, 470, BNB)
    const prices = new Map<string, number>()
    const a = lpModel(flipped, prices)!, b = lpModel(straight, prices)!
    expect(a.volatile).toBe('WBNB')
    expect(a.lowUsd).toBeCloseTo(430, 9)
    expect(a.highUsd).toBeCloseTo(470, 9)
    expect(a.nowUsd).toBeCloseTo(BNB, 9)
    for (const pct of [-30, -5, 0, 2, 30]) {
      const k = 1 + pct / 100
      const va = lpValue(a.L, a.a, a.b, (a.u0 * (a.stable0 ? 1 : k)) / (a.u1 * (a.stable1 ? 1 : k))) * a.u1 * (a.stable1 ? 1 : k)
      expect(va).toBeCloseTo(lpValue(L_WBNB, 430, 470, BNB * k), 4)
      expect(lpValue(b.L, b.a, b.b, BNB * k)).toBeCloseTo(lpValue(L_WBNB, 430, 470, BNB * k), 4)
    }
  })
  it('values a pair with no dollar side from a price the read already has', () => {
    const p = { ...tokenFirstRange('3', 'CAKE', L_CAKE, 1.55, 1.9, 1.7), token1: 'WBNB', pair: 'CAKE/WBNB' }
    const prices = knownPrices(base())
    expect(lpModel(p, new Map())).toBeNull()
    const m = lpModel(p, prices)!
    expect(m.volatile).toBeNull()
    expect(m.u1).toBe(BNB)
  })
})

describe('Venus health and liquidation', () => {
  const r = base({ venus: venus(2220) })
  const v = venusModel(r)!
  it('matches the reader health factor at today\'s price', () => {
    expect(hfAt(v, 1)).toBeCloseTo(r.venus.healthFactor!, 3)
  })
  it('agrees with the chain reader\'s liquidation price and drop within 0.5%', () => {
    const k = liquidationK(v)!
    const bnb = r.venus.markets.find((m) => m.symbol === 'BNB')!
    expect(Math.abs(BNB * k - bnb.liquidationPriceUsd!) / bnb.liquidationPriceUsd!).toBeLessThan(0.005)
    expect(Math.abs((1 - k) * 100 - bnb.pctDropToLiquidation!) / bnb.pctDropToLiquidation!).toBeLessThan(0.005)
    expect(hfAt(v, k)).toBeCloseTo(1, 9)
  })
  it('liquidates on a rise when the debt moves with BNB and the collateral does not', () => {
    const vv = { basis: 'liquidation' as const, cs: 1600, cv: 0, bs: 0, bv: 1000, suppliedS: 2000, suppliedV: 0, borrowedS: 0, borrowedV: 1000 }
    expect(liquidationK(vv)).toBeCloseTo(1.6, 9)
  })
  it('has no liquidation move when nothing on the loan moves', () => {
    expect(liquidationK({ basis: 'liquidation', cs: 800, cv: 0, bs: 500, bv: 0, suppliedS: 1000, suppliedV: 0, borrowedS: 500, borrowedV: 0 })).toBeNull()
  })
  it('repays exactly to the target, as the package does', () => {
    const repay = repayToTarget(r.venus.weightedCollateralUsd, r.venus.totalBorrowedUsd, TARGET_HF)
    expect(repay).toBeCloseTo(exactRepayToReachTargetHf(r.venus.weightedCollateralUsd, r.venus.totalBorrowedUsd, TARGET_HF), 9)
    expect(r.venus.weightedCollateralUsd / (r.venus.totalBorrowedUsd - repay)).toBeCloseTo(TARGET_HF, 9)
  })
})

describe('the stress test', () => {
  const r = base({ venus: venus(2220) })
  const m = stressModel(r)!
  it('reads today at zero', () => {
    const now = at(m, 0, LOAN_LINE)
    expect(now.bnbUsd).toBe(BNB)
    expect(now.hf).toBeCloseTo(r.venus.healthFactor!, 3)
    expect(now.loan).toBe('under')
    expect(now.net).toBeCloseTo(4.2 * BNB + 1200 - 2220, 6)
  })
  it('puts the Liquidation preset at health 1.00 within 0.01, reading Liquidated there and just past it', () => {
    const p = liquidationPreset(m)!
    expect(p).toBeLessThan(0)
    const s = at(m, p, LOAN_LINE)
    expect(Math.abs(s.hf! - 1)).toBeLessThan(0.01)
    expect(s.loan).toBe('liquidated')
    expect(at(m, p - 0.5, LOAN_LINE).loan).toBe('liquidated')
    expect(at(m, p + 0.5, LOAN_LINE).loan).toBe('under')
  })
  it('reads Safe above the line', () => {
    expect(at(m, 30, LOAN_LINE).loan).toBe('safe')
  })
  it('has no Liquidation preset when the move is outside the slider', () => {
    const safe = stressModel(base({ venus: venus(400) }))!
    expect(safe.liquidationPct).toBeNull()
    expect(liquidationPreset(safe)).toBeNull()
  })
  it('draws a dashed run left of the liquidation price and the hatched zone up to it', () => {
    const g = chartGeometry(m, LOAN_LINE)
    expect(g.runs.map((x) => x.liquidated)).toEqual([true, false])
    expect(g.liqZone!.x0).toBe(0)
    expect(g.liqZone!.x1).toBeCloseTo(xOfPct(m.liquidationPct!), 6)
    expect(g.area).toHaveLength(1)
  })
  it('draws one band per dollar range, named by its token', () => {
    const lp = base({ pancakeV3: { ok: true, error: null, emptyPositions: 0, positions: [usdtFirstRange('9', 'WBNB', L_WBNB, 430, 470, BNB)] } })
    const g = chartGeometry(stressModel(lp)!, LOAN_LINE)
    expect(g.bands).toHaveLength(1)
    expect(g.bands[0]!.label).toBe('WBNB range')
    expect(g.liqZone).toBeNull()
  })
  it('names a second token for the cursor when a range holds one', () => {
    const lp = base({ pancakeV3: { ok: true, error: null, emptyPositions: 0, positions: [usdtFirstRange('8', 'CAKE', L_CAKE, 1.55, 1.9, CAKE)] } })
    const sm = stressModel(lp)!
    expect(sm.tag?.symbol).toBe('CAKE')
    expect(at(sm, 10, LOAN_LINE).tagUsd).toBeCloseTo(CAKE * 1.1, 9)
  })
  it('has nothing to show when nothing moves with BNB', () => {
    expect(movesWithBnb(stressModel(base())!, DUST_USD)).toBe(false)
    expect(movesWithBnb(m, DUST_USD)).toBe(true)
  })
  it('maps a drag on the chart to half-percent steps', () => {
    expect(pctOfX(0)).toBe(-50)
    expect(pctOfX(1)).toBe(50)
    expect(pctOfX(0.5)).toBe(0)
    expect(pctOfX(0.3237)).toBe(-17.5)
  })
})
