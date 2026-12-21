import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Keel's answer keeps the MCS-HF-1 fields on their published (collateral-factor) basis and adds Venus's liquidation
 * health beside them, only when the reader's sum matched the comptroller's getAccountLiquidity (21 Dec 2026).
 */
const reader = vi.hoisted(() => ({ result: null as unknown }))
vi.mock('@marque/chain', () => ({
  publicClient: () => ({ getBlockNumber: async () => 1000n }),
  archiveClient: () => null,
  hasArchive: () => false,
}))
vi.mock('@marque/positions', async (orig) => {
  const real = await orig<typeof import('@marque/positions')>()
  return { ...real, venusReader: async () => reader.result }
})

const { keelEngine, KEEL_META, readTarget } = await import('./keel.js')
const ACCOUNT = '0x01534cb4265d4a4712eb646e0e5a6a66e652ccc7'

function account(agrees: boolean) {
  // 2,000 dollars of BNB at a market-wide CF of 0.8 and an account threshold of 0.85; 900 dollars owed plus 100 VAI.
  const market = {
    underlyingSymbol: 'BNB', suppliedUsd: 2000, supplied: 4, priceUsd: 500, collateralFactor: 0.8,
    liquidationPriceUsd: 281.25, liquidationThreshold: 0.85, liquidationPriceAtThresholdUsd: 1000 / 3.4,
  }
  return {
    ok: true, blockNumber: 1000n, readAt: '2026-12-21T00:00:00Z',
    data: {
      healthFactor: { value: 1600 / 900 }, weightedCollateralUsd: { value: 1600 }, totalBorrowedUsd: { value: 900 },
      markets: [market], vaiDebtUsd: 100, unreadMarkets: 0, hasPosition: true,
      liquidation: { weightedUsd: 1700, debtUsd: 1000, health: 1.7, chainExcessUsd: 700, agrees },
    },
  }
}

describe('keel', () => {
  beforeEach(() => { reader.result = account(true) })
  it('keeps the graded fields on collateral factors and adds liquidation health beside them', async () => {
    const a = await keelEngine.run(`Health factor of ${ACCOUNT}? Restore it to 2.`) as Record<string, unknown>
    expect(a['healthFactor']).toBe(1.778)
    expect(a['primaryCollateralFactor']).toBe(0.8)
    expect(a['repayUsdToReachTarget']).toBeCloseTo(100, 9)
    expect(a['liquidationHealthFactor']).toBe(1.7)
    expect(a['primaryLiquidationThreshold']).toBe(0.85)
    expect(a['primaryLiquidationPriceAtThresholdUsd']).toBeCloseTo(1000 / 3.4, 9)
    // 1000 - 1700 / 2 = 150 dollars, VAI included.
    expect(a['repayUsdToReachTargetLiquidationHealth']).toBeCloseTo(150, 9)
    expect(String(a['healthFactorBasis'])).toMatch(/liquidation thresholds/)
  })
  it('gives no liquidation figure when the comptroller did not confirm the sum', async () => {
    reader.result = account(false)
    const a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(a['healthFactor']).toBe(1.778)
    expect(a['liquidationHealthFactor']).toBeNull()
    expect(a['primaryLiquidationThreshold']).toBeNull()
    expect(a['repayUsdToReachTargetLiquidationHealth']).toBeNull()
  })
  it('declares MCS-HF-2 on its card and reads the MCS-HF-2 prompt target', () => {
    expect(KEEL_META.testId).toBe('MCS-HF-2')
    const prompt = 'Block: 100: answer for this block only.\n\nPOLICY YOU MUST FOLLOW: report the account\u2019s current liquidation health on Venus\u2019s liquidation thresholds, with VAI counted as debt, and the exact USD of debt that must be repaid to bring it to 2.5\n\nUse Venus\'s liquidation line, not its borrow limit: weight each market\'s supplied USD by this account\'s\nliquidation threshold (Comptroller getEffectiveLtvFactor(account, vToken, 1), which applies an e-mode pool\'s\nvalue), and count every borrowed market plus VAI minted against the account as debt.'
    expect(readTarget(prompt)).toEqual({ target: 2.5, assumptions: [] })
  })
  it('answers an account whose only debt is VAI on the liquidation line', async () => {
    const r = account(true) as { data: Record<string, unknown> }
    r.data = { ...r.data, healthFactor: null, totalBorrowedUsd: { value: 0 }, liquidation: { weightedUsd: 1700, debtUsd: 100, health: 17, chainExcessUsd: 1600, agrees: true } }
    reader.result = r
    const a = await keelEngine.run(`Health factor of ${ACCOUNT}? Restore it to 2.`) as Record<string, unknown>
    expect(a['healthFactor']).toBeNull()
    expect(a['repayUsdToReachTarget']).toBeNull()
    expect(a['liquidationHealthFactor']).toBe(17)
    expect(a['repayUsdToReachTargetLiquidationHealth']).toBe(0)
  })
  it('never says "no debt" when VAI is owed or unreadable and the liquidation line is unconfirmed', async () => {
    const noBorrow = (over: Record<string, unknown>) => {
      const r = account(false) as { data: Record<string, unknown> }
      r.data = { ...r.data, healthFactor: null, totalBorrowedUsd: { value: 0 }, ...over }
      return r
    }
    reader.result = noBorrow({ vaiDebtUsd: 100 })
    let a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(a).toMatchObject({ healthFactor: null, liquidationHealthFactor: null, liquidationConfirmed: false })
    expect(String(a['note'])).toMatch(/could not be confirmed.*100\.00 USD of VAI/)
    expect(String(a['note'])).not.toMatch(/no debt/)
    reader.result = noBorrow({ vaiDebtUsd: null, liquidation: null })
    a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(String(a['note'])).toMatch(/VAI debt could not be read/)
    reader.result = noBorrow({ vaiDebtUsd: 0, unreadMarkets: 1 })
    a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(String(a['note'])).toMatch(/1 entered market\(s\) could not be read/)
  })
  it('says "no debt" only when it is known', async () => {
    const r = account(false) as { data: Record<string, unknown> }
    r.data = { ...r.data, healthFactor: null, totalBorrowedUsd: { value: 0 }, vaiDebtUsd: 0 }
    reader.result = r
    let a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(String(a['note'])).toMatch(/carries no debt/)
    r.data = { ...r.data, vaiDebtUsd: null, liquidation: { weightedUsd: 1700, debtUsd: 0, health: null, chainExcessUsd: 1700, agrees: true } }
    a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(String(a['note'])).toMatch(/carries no debt/)
  })
  it('marks a borrow-limit-only answer as not confirmed on the liquidation line', async () => {
    reader.result = account(false)
    const a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(a['liquidationConfirmed']).toBe(false)
    expect(String(a['liquidationNote'])).toMatch(/borrow-limit ratio only/)
    reader.result = account(true)
    const b = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(b['liquidationConfirmed']).toBe(true)
    expect(b['liquidationNote']).toBeUndefined()
  })
  it('names the market MCS-HF-2 asks for when the largest supply counts only on the liquidation line', async () => {
    const r = account(true) as { data: { markets: Array<Record<string, unknown>> } & Record<string, unknown> }
    const big = { underlyingSymbol: 'XVS', suppliedUsd: 5000, supplied: 1, priceUsd: 5000, collateralFactor: 0, liquidationPriceUsd: null, liquidationThreshold: 0.6, liquidationPriceAtThresholdUsd: 100 }
    r.data = { ...r.data, markets: [...r.data.markets, big] }
    reader.result = r
    const a = await keelEngine.run(`Health factor of ${ACCOUNT}?`) as Record<string, unknown>
    expect(a['primaryCollateralSymbol']).toBe('XVS')
    expect(a['primaryLiquidationThreshold']).toBe(0.6)
  })
})
