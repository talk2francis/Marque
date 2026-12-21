import { describe, expect, it } from 'vitest'
import { loanHealth } from './loan-health'

describe('loanHealth (MCS-HF-2 basis in the browser)', () => {
  it('uses the liquidation line only when the comptroller confirmed it', () => {
    expect(loanHealth({ healthFactor: 1.778, liquidation: { health: 1.7, agrees: true } })).toEqual({ health: 1.7, basis: 'liquidation' })
    expect(loanHealth({ healthFactor: 1.778, liquidation: { health: 1.7, agrees: false } })).toEqual({ health: 1.778, basis: 'borrow-limit' })
    expect(loanHealth({ healthFactor: 1.778, liquidation: null })).toEqual({ health: 1.778, basis: 'borrow-limit' })
    expect(loanHealth(null)).toEqual({ health: null, basis: 'borrow-limit' })
  })
  it('VAI-only debt has a liquidation health with no borrow-limit ratio', () => {
    expect(loanHealth({ healthFactor: null, liquidation: { health: 17, agrees: true } })).toEqual({ health: 17, basis: 'liquidation' })
  })
})
