import { describe, expect, it } from 'vitest'
import { DUST_USD, LOAN_LINE } from '@marque/positions'
import { readout, repayParts, verdictText, type Readout, type Row } from './readout'
import { at, chartGeometry, liquidationPreset, lpModel, stressModel, venusBasis } from './stress'
import type { PositionsResponse, V3Position } from './types'
import { BNB, base, confirmed, market, tokenFirstRange, usdtFirstRange, venus } from './test-fixtures'

/**
 * The orchestrator's targeted checks of 20 Dec 2026: failed or partial readers never read as zero debt or no risk,
 * liquidation is a scenario on Venus's own line, repayments never exceed a token's debt, ranges with no price are
 * named rather than valued at zero, and approvals stay out of the verdict while unchecked.
 */
const read = (r: PositionsResponse): Readout => readout(r, { line: LOAN_LINE, dustUsd: DUST_USD, approvals: null })
const loanOf = (x: Readout) => x.groups.flatMap((g) => g.rows).find((r): r is Extract<Row, { kind: 'loan' }> => r.kind === 'loan')

describe('failed or partial readers', () => {
  it('a failed Venus read never says nothing is borrowed and never says nothing needs you', () => {
    const x = read(base({ venus: { ok: false, error: 'comptroller_unreadable', hasPosition: false, healthFactor: null, weightedCollateralUsd: 0, totalBorrowedUsd: 0, markets: [] } }))
    const v = verdictText(x.verdict)
    expect(v).not.toMatch(/Nothing is borrowed/)
    expect(v).toMatch(/^In what could be read, holds /)
    expect(v).toMatch(/Nothing in that needs you now\.$/)
    expect(x.missing).toEqual(['Venus'])
  })
  it('a Venus read with an unread market shows no loan, no debt and names the gap', () => {
    const v = venus(2220)
    const x = read(base({ venus: { ...v, unreadMarkets: 1 } }))
    expect(loanOf(x)).toBeUndefined()
    expect(x.debtUsd).toBe(0)
    expect(x.missing).toEqual(['Venus (some of its markets did not answer)'])
    expect(verdictText(x.verdict)).not.toMatch(/Nothing is borrowed/)
    expect(stressModel(base({ venus: { ...v, unreadMarkets: 1 } }))?.venus).toBeNull()
  })
  it('failed wallet balances are not counted and the reading says it is partial', () => {
    const x = read(base({ spot: { ok: false, totalValueUsd: 0, idleStableUsd: 0, balances: [] }, venus: venus(1000) }))
    expect(x.missing).toEqual(['wallet balances'])
    expect(verdictText(x.verdict)).toMatch(/^In what could be read, holds .* on Venus\. Nothing in that needs you now\.$/)
    expect(x.empty).toBe(false)
  })
  it('a complete read with nothing borrowed says so, on Venus only', () => {
    expect(verdictText(read(base({ spot: { ok: true, totalValueUsd: 100, idleStableUsd: 0, balances: [{ symbol: 'CAKE', amount: 50, priceUsd: 2, valueUsd: 100 }] } })).verdict))
      .toBe('Holds $100. Nothing is borrowed on Venus. Nothing needs you now.')
  })
})

describe('Venus liquidation thresholds', () => {
  // 1,000 USDT owed against 4.20 BNB (CF 0.8, LT 0.8) and 2,000 dollars of SOL (CF 0.65, LT 0.72).
  const markets = () => [market('BNB', BNB, 4.2 * BNB, 0), market('SOL', 200, 2000, 0, 0.65, 0.72), market('USDT', 1, 0, 2500)]
  const cfWeighted = 4.2 * BNB * 0.8 + 2000 * 0.65
  const ltWeighted = 4.2 * BNB * 0.8 + 2000 * 0.72
  const loan = (agrees: boolean, lt = true): PositionsResponse['venus'] => {
    const ms = lt ? markets() : markets().map((m) => ({ ...m, liquidationThreshold: null }))
    return {
      ok: true, error: null, hasPosition: true, healthFactor: Math.round((cfWeighted / 2500) * 1000) / 1000,
      weightedCollateralUsd: cfWeighted, totalBorrowedUsd: 2500, markets: ms, unreadMarkets: 0,
      liquidation: lt ? confirmed(markets(), agrees) : null,
    }
  }
  it('reads health on the liquidation line when the comptroller agrees', () => {
    const r = base({ venus: loan(true) })
    expect(venusBasis(r)).toBe('liquidation')
    const l = loanOf(read(r))!
    expect(l.loan.basis).toBe('liquidation')
    expect(l.loan.hf).toBeCloseTo(ltWeighted / 2500, 9)
    // The liquidation move uses thresholds: with BNB and SOL both moving, k = 2500 / (ltWeighted).
    expect(l.loan.liquidation!.movePct).toBeCloseTo((2500 / ltWeighted - 1) * 100, 6)
    const m = stressModel(r)!
    expect(at(m, l.loan.liquidation!.movePct, LOAN_LINE).hf).toBeCloseTo(1, 6)
  })
  it('falls back to the borrow limit, with no liquidation figure, when the comptroller disagrees or a threshold is unread', () => {
    for (const v of [loan(false), loan(true, false)]) {
      const r = base({ venus: v })
      expect(venusBasis(r)).toBe('borrow-limit')
      const x = read(r)
      const l = loanOf(x)!
      expect(l.loan.basis).toBe('borrow-limit')
      expect(l.loan.hf).toBeCloseTo(cfWeighted / 2500, 2)
      expect(l.loan.liquidation).toBeNull()
      expect(l.sentence).toMatch(/liquidation line could not be confirmed/)
      const m = stressModel(r)!
      expect(m.liquidationPct).toBeNull()
      expect(liquidationPreset(m)).toBeNull()
      expect(chartGeometry(m, LOAN_LINE).liqZone).toBeNull()
      // Even at a deep fall the scenario never calls the loan liquidated on the borrow-limit basis.
      expect(at(m, -50, LOAN_LINE).loan).not.toBe('liquidated')
    }
  })
})

describe('account-specific Venus weights and VAI (21 Dec 2026)', () => {
  // An e-mode style account: market-wide BNB CF 0.8, but this account's effective CF 0.9 and threshold 0.93.
  const ms = () => [market('BNB', BNB, 4.2 * BNB, 0, 0.8, 0.93), market('USDT', 1, 0, 1500)].map((m) => m.symbol === 'BNB' ? { ...m, effectiveCollateralFactor: 0.9 } : m)
  const read2 = (vaiUsd: number, agrees = true, capacity = true): PositionsResponse => base({ venus: {
    ok: true, error: null, hasPosition: true, healthFactor: Math.round((4.2 * BNB * 0.8 / 1500) * 1000) / 1000,
    weightedCollateralUsd: 4.2 * BNB * 0.8, totalBorrowedUsd: 1500, markets: ms(), unreadMarkets: 0, vaiDebtUsd: vaiUsd,
    liquidation: confirmed(ms(), agrees, vaiUsd), borrowCapacity: capacity ? confirmed(ms(), true, vaiUsd, 'effectiveCollateralFactor') : null,
  } })
  it('reads health on the account\'s own threshold and counts VAI as debt', () => {
    const l = loanOf(read(read2(200)))!
    expect(l.loan.basis).toBe('liquidation')
    expect(l.loan.hf).toBeCloseTo((4.2 * BNB * 0.93) / 1700, 9)
    expect(l.loan.borrowedUsd).toBeCloseTo(1700, 9)
    expect(read(read2(200)).debtUsd).toBeCloseTo(1700, 9)
    // The liquidation move: 4.2 * BNB * 0.93 * k = 1700 (VAI and USDT stay at a dollar).
    expect(l.loan.liquidation!.movePct).toBeCloseTo((1700 / (4.2 * BNB * 0.93) - 1) * 100, 6)
  })
  it('falls back to the confirmed borrowing capacity, named borrow limit, when the liquidation total disagrees', () => {
    const l = loanOf(read(read2(200, false)))!
    expect(l.loan.basis).toBe('borrow-limit')
    expect(l.loan.hf).toBeCloseTo((4.2 * BNB * 0.9) / 1700, 9)
    expect(l.loan.liquidation).toBeNull()
  })
  it('uses the market-wide ratio only when neither total is confirmed', () => {
    const l = loanOf(read(read2(0, false, false)))!
    expect(l.loan.basis).toBe('borrow-limit')
    expect(l.loan.hf).toBeCloseTo(Math.round((4.2 * BNB * 0.8 / 1500) * 1000) / 1000, 9)
  })
  it('repays VAI as a dollar debt after the larger market debt', () => {
    const vaiHeavy = base({ venus: {
      ok: true, error: null, hasPosition: true, healthFactor: 0.5, weightedCollateralUsd: 0, totalBorrowedUsd: 300,
      markets: [market('USDT', 1, 600, 300)], unreadMarkets: 0, vaiDebtUsd: 500,
      liquidation: confirmed([market('USDT', 1, 600, 300)], true, 500), borrowCapacity: null,
    } })
    const step = read(vaiHeavy).steps.find((s) => s.category === 'health_factor')!
    // Target 1.50: 800 - 480 / 1.5 = 480 to repay: 480 VAI first (the larger debt), never more than the 500 owed.
    expect(step.parts.map((p) => p.t).join('')).toMatch(/^Repay 480(\.0+)? VAI so the loan is back at health 1\.50\.$/)
  })
})

describe('repayments', () => {
  it('never asks for more of a token than is owed in it', () => {
    const ms = [market('USDT', 1, 0, 300), market('BNB', BNB, 0, 0.5 * BNB), market('CAKE', 2, 0, 100)]
    const rp = repayParts(ms, 600)!
    expect(rp.parts.map((p) => p.symbol)).toEqual(['USDT', 'BNB', 'CAKE'])
    for (const p of rp.parts) {
      const owed = ms.find((m) => m.symbol === p.symbol)!
      expect(p.usd).toBeLessThanOrEqual(owed.borrowedUsd + 1e-9)
    }
    expect(rp.parts.reduce((t, p) => t + p.usd, 0)).toBeCloseTo(600, 9)
    expect(rp.parts[1]!.amount).toBeCloseTo(0.5, 9)
  })
  it('states no repayment when a borrowed token has no price', () => {
    expect(repayParts([market('USDT', 1, 0, 100), { ...market('XYZ', 0, 0, 0), borrowedUsd: 400 }], 300)).toBeNull()
    expect(repayParts([market('USDT', 1, 0, 100)], 0)).toBeNull()
  })
  it('the step lists each token it repays', () => {
    // 0.90 BNB and 400 USDT owed against 600 USDT supplied: reaching 1.50 needs more than the whole BNB debt.
    const ms = [market('BNB', BNB, 0, 0.9 * BNB), market('USDT', 1, 600, 400)]
    const r = base({ venus: {
      ok: true, error: null, hasPosition: true, healthFactor: 0.593, weightedCollateralUsd: 480, totalBorrowedUsd: 400 + 0.9 * BNB,
      markets: ms, unreadMarkets: 0, liquidation: confirmed(ms),
    } })
    const step = read(r).steps.find((s) => s.category === 'health_factor')!
    const text = step.parts.map((p) => p.t).join('')
    expect(text).toMatch(/^Repay [\d.]+ BNB and [\d,.]+ USDT so the loan is back at health 1\.50\.$/)
    expect(Number(step.parts[1]!.t.split(' ')[0]!)).toBeLessThanOrEqual(0.9 + 1e-9)
  })
})

describe('LP valuation', () => {
  const unpricedPair: V3Position = {
    tokenId: '9', pair: 'FOO/BAR', fee: 2500, inRange: true, priceLower: 1, priceUpper: 4, priceCurrent: 2, priceUnit: 'BAR/FOO',
    pctToLower: 0, pctToUpper: 0, rangePosition: 0.5, amount0: 10, amount1: 10, token0: 'FOO', token1: 'BAR', fees0: 0, fees1: 0,
  }
  it('names a range with no price instead of valuing it at zero', () => {
    const x = read(base({ pancakeV3: { ok: true, error: null, emptyPositions: 0, positions: [unpricedPair] } }))
    expect(x.unvaluedRanges).toEqual(['FOO/BAR'])
    expect(x.empty).toBe(false)
    expect(verdictText(x.verdict)).toMatch(/^In what could be read/)
  })
  it('a range with no amounts (no liquidity) is never modelled', () => {
    expect(lpModel({ ...unpricedPair, token1: 'USDT', amount0: 0, amount1: 0 }, new Map())).toBeNull()
  })
  it('values an inverted pair (USDT first) the same as the volatile-first one', () => {
    const a = lpModel(usdtFirstRange('1', 'WBNB', 3455.4265, 400, 520, BNB), new Map())!
    const b = lpModel(tokenFirstRange('2', 'WBNB', 3455.4265, 400, 520, BNB), new Map())!
    expect(a.nowUsd).toBeCloseTo(b.nowUsd!, 6)
    expect(a.lowUsd).toBeCloseTo(400, 6)
    expect(a.highUsd).toBeCloseTo(520, 6)
    const va = read(base({ pancakeV3: { ok: true, error: null, emptyPositions: 0, positions: [usdtFirstRange('1', 'WBNB', 3455.4265, 400, 520, BNB)] } }))
    const vb = read(base({ pancakeV3: { ok: true, error: null, emptyPositions: 0, positions: [tokenFirstRange('2', 'WBNB', 3455.4265, 400, 520, BNB)] } }))
    expect(va.grossUsd).toBeCloseTo(vb.grossUsd, 4)
  })
})

describe('approvals stay out while unchecked', () => {
  it('no approvals row, clause or step without a reader', () => {
    const x = read(base({ venus: venus(2220) }))
    expect(x.groups.flatMap((g) => g.rows).some((r) => r.kind === 'approvals')).toBe(false)
    expect(x.steps.some((s) => s.category === 'security')).toBe(false)
    expect(verdictText(x.verdict)).not.toMatch(/approv/i)
  })
})

describe('live review fixes (20 Dec 2026)', () => {
  it('a Venus supply with no debt is a row, so the total is never shown beside "no positions"', () => {
    const ms = [market('USDT', 1, 1.47, 0)]
    const x = read(base({ venus: { ok: true, error: null, hasPosition: true, healthFactor: null, weightedCollateralUsd: 1.18, totalBorrowedUsd: 0, markets: ms, unreadMarkets: 0, liquidation: null } }))
    const rows = x.groups.flatMap((g) => g.rows)
    expect(rows.map((r) => r.kind)).toEqual(['supply'])
    expect(rows[0]!.sentence).toBe('1.47 USDT on Venus, with nothing borrowed against it.')
    expect(verdictText(x.verdict)).toBe('Holds $1.47. Nothing is borrowed on Venus. Nothing needs you now.')
  })
  it('a trace balance never prints in scientific notation', async () => {
    const { amount } = await import('./format')
    expect(amount(7.2e-17)).toBe('under 0.000001')
    expect(amount(0.0001234)).toBe('0.0001234')
    expect(amount(0.5)).toBe('0.5')
  })
})

describe('VAI debt and "nothing borrowed"', () => {
  it('never says nothing is borrowed while the VAI debt is unread', () => {
    const ms = [market('USDT', 1, 50, 0)]
    const x = read(base({ venus: { ok: true, error: null, hasPosition: true, healthFactor: null, weightedCollateralUsd: 40, totalBorrowedUsd: 0, markets: ms, unreadMarkets: 0, vaiDebtUsd: null, liquidation: null } }))
    expect(verdictText(x.verdict)).not.toMatch(/Nothing is borrowed/)
    expect(x.groups.flatMap((g) => g.rows).some((r) => r.kind === 'supply')).toBe(false)
  })
})
