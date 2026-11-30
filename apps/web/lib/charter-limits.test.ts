import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BETA_CAPS, BETA_NOTE, WALLET_CAP_USD, betaRefusal, exposureOf } from './charter-limits'
import { KIND_RISKS, risksFor } from './charter-risks'

const e18 = (n: number) => (BigInt(n) * 10n ** 18n).toString()

describe('beta limits (E1 to E5)', () => {
  it('uses the approved values', () => {
    expect(BETA_CAPS).toEqual({ loan: 50, yield: 100, grid: 50 })
    expect(WALLET_CAP_USD).toBe(200)
  })
  it('does not suggest an audit has started', () => {
    for (const m of [BETA_NOTE, betaRefusal('loan', 51, 0), betaRefusal('yield', 80, 150), betaRefusal('range', 0, 0)]) {
      expect(m).toContain('Until an independent audit is complete')
      expect(m).not.toMatch(/during the/i)
    }
  })
  it('refuses a grant over its kind cap', () => {
    expect(betaRefusal('loan', 51, 0)).toContain('at most 50')
    expect(betaRefusal('yield', 100, 0)).toBeNull()
    expect(betaRefusal('grid', 50.01, 0)).toContain('buy cap of at most 50')
  })
  it('refuses a grant that takes the wallet over 200', () => {
    expect(betaRefusal('yield', 80, 150)).toContain('at most $50')
    expect(betaRefusal('loan', 40, 160)).toBeNull()
  })
  it('refuses every new Range Keeper', () => {
    expect(betaRefusal('range', 0, 0)).toContain('paused in the Marque interface')
  })
  it('counts budget plus tips, supply cap and buy cap as exposure', () => {
    expect(exposureOf({ kind: 'loan', params: { p: { budget: e18(9) }, tipBudget: e18(1) } })).toBe(10)
    expect(exposureOf({ kind: 'yield', params: { p: { supplyCap: e18(30) } } })).toBe(30)
    expect(exposureOf({ kind: 'grid', params: { p: { buyCap: e18(16) } } })).toBe(16)
    expect(exposureOf({ kind: 'range', params: {} })).toBe(0)
  })
})

describe('what can go wrong', () => {
  it('every kind names its own failure modes and the common ones', () => {
    for (const k of ['loan', 'yield', 'grid', 'range'] as const) {
      expect(KIND_RISKS[k].length).toBeGreaterThanOrEqual(3)
      expect(risksFor(k).some((r) => r.includes('no independent audit'))).toBe(true)
    }
  })
})

describe('the review step', () => {
  // The Seal is dark in both themes. Without the dark-panel text colours, its titles were invisible in Day mode.
  it('uses the dark panel colours, so its risks can be read in Day mode', () => {
    const seal = readFileSync(new URL('../app/charters/_components/Seal.tsx', import.meta.url), 'utf8')
    expect(seal).toMatch(/className=\{styles\.doc\}[^>]*data-surface="chamber"/)
  })
})
