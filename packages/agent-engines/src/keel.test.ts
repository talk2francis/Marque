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
      markets: [market], vaiDebtUsd: 100,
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
})
