import { describe, expect, it } from 'vitest'
import { POSITION_SAMPLES, showsCase, type SampleFacts } from './samples.js'

const none: SampleFacts = { healthFactor: null, liveRanges: 0, idleStableUsd: 0, breakEvenUsd: null, balances: [] }

describe('position samples', () => {
  it('lists real addresses, one per case, each labelled', () => {
    expect(POSITION_SAMPLES.length).toBeGreaterThan(0)
    for (const s of POSITION_SAMPLES) expect(s.addr).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(new Set(POSITION_SAMPLES.map((s) => s.case)).size).toBe(POSITION_SAMPLES.length)
  })
  it('a loan shows its case only under the line', () => {
    expect(showsCase('loan', { ...none, healthFactor: 1.12 })).toBe(true)
    expect(showsCase('loan', { ...none, healthFactor: 1.25 })).toBe(false)
    expect(showsCase('loan', none)).toBe(false)
  })
  it('idle capital counts only above break-even', () => {
    expect(showsCase('idle', { ...none, idleStableUsd: 557, breakEvenUsd: 0.52 })).toBe(true)
    expect(showsCase('idle', { ...none, idleStableUsd: 0.4, breakEvenUsd: 0.52 })).toBe(false)
    expect(showsCase('idle', { ...none, idleStableUsd: 557 })).toBe(false)
  })
  it('a grid candidate needs a non-stable balance of at least a dollar', () => {
    expect(showsCase('grid', { ...none, balances: [{ symbol: 'BNB', valueUsd: 497 }] })).toBe(true)
    expect(showsCase('grid', { ...none, balances: [{ symbol: 'USDT', valueUsd: 497 }, { symbol: 'CAKE', valueUsd: 0.3 }] })).toBe(false)
  })
  it('an LP sample needs a range with liquidity', () => {
    expect(showsCase('lp', { ...none, liveRanges: 1 })).toBe(true)
    expect(showsCase('lp', none)).toBe(false)
  })
})
