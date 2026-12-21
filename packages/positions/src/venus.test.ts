import { describe, it, expect, vi } from 'vitest'
import type { PublicClient } from 'viem'
import { exactRepayToReachTargetHf, healthFactorOf, venusReader, weightedOf } from './venus.js'

describe('pinned Venus reads', () => {
  const account = `0x${'1'.repeat(40)}` as const
  const market = `0x${'2'.repeat(40)}` as const
  const underlying = `0x${'3'.repeat(40)}` as const
  const oracle = `0x${'4'.repeat(40)}` as const
  const vai = `0x${'5'.repeat(40)}` as const
  const wad = 10n ** 18n, blockNumber = 123456789n

  /**
   * One market: 1,000 supplied and 400 borrowed at a price of 2 (2,000 and 800 dollars), market-wide collateral factor
   * 0.8. The account's effective weights are a collateral factor of 0.75 and a threshold of 0.85; VAI debt 100 dollars.
   */
  function client(over: { liquidity?: readonly [bigint, bigint, bigint]; power?: readonly [bigint, bigint, bigint]; vaiDebt?: bigint | Error; lt?: 'fail' } = {}) {
    let started = 0, initial = 0
    let releaseInitial!: () => void
    const initialBarrier = new Promise<void>(resolve => { releaseInitial = resolve })
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    const readContract = vi.fn(async (args: { functionName: string; blockNumber: bigint }) => {
      expect(args.blockNumber).toBe(blockNumber)
      if (args.functionName === 'getAssetsIn' || args.functionName === 'oracle') {
        initial++; if (initial === 2) releaseInitial()
        await initialBarrier
        return args.functionName === 'getAssetsIn' ? [market] : oracle
      }
      // Liquidation: 2000 * 0.85 - (800 + 100) = 800. Borrowing power: 2000 * 0.75 - 900 = 600.
      if (args.functionName === 'getAccountLiquidity') return over.liquidity ?? [0n, 800n * wad, 0n]
      if (args.functionName === 'getBorrowingPower') return over.power ?? [0n, 600n * wad, 0n]
      if (args.functionName === 'vaiController') return vai
      if (args.functionName === 'getVAIRepayAmount') { const v = over.vaiDebt ?? 100n * wad; if (v instanceof Error) throw v; return v }
      if (args.functionName === 'decimals') return 18
      if (args.functionName === 'symbol') return 'USDT'
      throw Error('Unexpected contract read')
    })
    const multicall = vi.fn(async (args: { contracts: Array<{ functionName: string; args?: readonly unknown[] }>; blockNumber: bigint; allowFailure: boolean }) => {
      expect(args.blockNumber).toBe(blockNumber)
      expect(args.allowFailure).toBe(true)
      started++
      if (started === 7) release()
      await barrier
      const c = args.contracts[0]!
      if (c.functionName === 'getEffectiveLtvFactor') {
        const strategy = c.args?.[2]
        expect(c.args?.[0]).toBe(account)
        if (strategy === 1 && over.lt === 'fail') return [{ status: 'failure' }]
        return [{ status: 'success', result: strategy === 1 ? 85n * wad / 100n : 75n * wad / 100n }]
      }
      const results: Record<string, unknown> = {
        getAccountSnapshot: [0n, 1000n * wad, 400n * wad, wad],
        markets: [true, 8n * wad / 10n, false], getUnderlyingPrice: 2n * wad,
        symbol: 'vUSDT', underlying,
      }
      return [{ status: 'success', result: results[c.functionName] }]
    })
    return { readContract, multicall } as unknown as PublicClient & { multicall: typeof multicall }
  }

  it('starts the seven independent batches together and keeps every original figure', async () => {
    const c = client()
    const result = await venusReader(account, { blockNumber, client: c })
    expect(c.multicall).toHaveBeenCalledTimes(7)
    expect(result.ok).toBe(true)
    if (!result.ok) throw Error(result.error)
    // The original fields keep their meaning: market-wide collateral factor, borrowed markets only.
    expect(result.data.weightedCollateralUsd.value).toBe(1600)
    expect(result.data.totalBorrowedUsd.value).toBe(800)
    expect(result.data.healthFactor?.value).toBe(2)
    expect(result.data.markets[0]).toMatchObject({ supplied: 1000, borrowed: 400, collateralFactor: 0.8, priceUsd: 2, liquidationPriceUsd: 1 })
  })

  it('reads liquidation health on the account\'s effective thresholds, with VAI as debt, checked against getAccountLiquidity', async () => {
    const result = await venusReader(account, { blockNumber, client: client() })
    if (!result.ok) throw Error(result.error)
    const d = result.data
    expect(d.vaiDebtUsd).toBe(100)
    expect(d.markets[0]).toMatchObject({ liquidationThreshold: 0.85, effectiveCollateralFactor: 0.75 })
    expect(d.liquidation).toMatchObject({ weightedUsd: 1700, debtUsd: 900, chainExcessUsd: 800, agrees: true })
    expect(d.liquidation?.health).toBeCloseTo(1700 / 900, 9)
    expect(d.borrowCapacity).toMatchObject({ weightedUsd: 1500, debtUsd: 900, chainExcessUsd: 600, agrees: true })
    expect(d.borrowCapacity?.health).toBeCloseTo(1500 / 900, 9)
    // Venus's own line: 1000 * 0.85 * p = 900, so p = 900 / 850.
    expect(d.markets[0]?.liquidationPriceAtThresholdUsd).toBeCloseTo(900 / 850, 9)
    expect(d.markets[0]?.pctDropToThresholdLiquidation).toBeCloseTo((2 - 900 / 850) / 2 * 100, 9)
  })

  it('does not agree when the comptroller answers otherwise (a rule this reader does not model)', async () => {
    const result = await venusReader(account, { blockNumber, client: client({ liquidity: [0n, 900n * wad, 0n] }) })
    if (!result.ok) throw Error(result.error)
    expect(result.data.liquidation?.agrees).toBe(false)
    expect(result.data.borrowCapacity?.agrees).toBe(true)
  })

  it('leaves both totals empty, and every original figure intact, when VAI debt or a threshold cannot be read', async () => {
    const noVai = await venusReader(account, { blockNumber, client: client({ vaiDebt: Error('reverted') }) })
    if (!noVai.ok) throw Error(noVai.error)
    expect(noVai.data).toMatchObject({ vaiDebtUsd: null, liquidation: null, borrowCapacity: null })
    expect(noVai.data.healthFactor?.value).toBe(2)
    const noLt = await venusReader(account, { blockNumber, client: client({ lt: 'fail' }) })
    if (!noLt.ok) throw Error(noLt.error)
    expect(noLt.data.liquidation).toBeNull()
    expect(noLt.data.markets[0]?.liquidationThreshold).toBeNull()
    expect(noLt.data.markets[0]?.liquidationPriceAtThresholdUsd).toBeNull()
    expect(noLt.data.borrowCapacity?.agrees).toBe(true)
  })
})

describe('weightedOf', () => {
  const liq = (liquidity: number, shortfall: number) => [0n, BigInt(liquidity) * 10n ** 16n, BigInt(shortfall) * 10n ** 16n] as const
  const m = [{ suppliedUsd: 1000, weight: 0.6 }, { suppliedUsd: 500, weight: 0.8 }]
  it('agrees with the comptroller when the weighted sum matches its total', () => {
    // 600 + 400 - 700 = 300 dollars of excess, given in cents.
    expect(weightedOf(m, 700, 0, liq(30000, 0))).toMatchObject({ weightedUsd: 1000, debtUsd: 700, agrees: true })
    expect(weightedOf(m, 1100, 0, liq(0, 10000))).toMatchObject({ chainExcessUsd: -100, agrees: true })
  })
  it('does not agree when the chain answers differently', () => {
    expect(weightedOf(m, 700, 0, liq(40000, 0))?.agrees).toBe(false)
  })
  it('does not agree when a market could not be read', () => {
    expect(weightedOf(m, 700, 1, liq(30000, 0))?.agrees).toBe(false)
  })
  it('is null without every weight or without the comptroller answer', () => {
    expect(weightedOf([{ suppliedUsd: 1, weight: null }], 0, 0, liq(0, 0))).toBeNull()
    expect(weightedOf(m, 700, 0, null)).toBeNull()
    expect(weightedOf(m, 700, 0, [1n, 0n, 0n])).toBeNull()
  })
})

/**
 * MCS-HF-1's tolerance is 0.005. The round trip below is held to 0.002, so the
 * engine that grades agents is four times tighter than the bar it enforces.
 */
const TOLERANCE = 0.002

describe('healthFactorOf', () => {
  it('is weighted collateral over borrows', () => {
    expect(healthFactorOf(1500, 1000)).toBeCloseTo(1.5, 9)
  })

  it('is null with no debt, rather than Infinity or a placeholder', () => {
    // Rendering "Infinity" or defaulting to 0 would both be fabricated metrics.
    expect(healthFactorOf(1500, 0)).toBeNull()
  })
})

describe('exactRepayToReachTargetHf', () => {
  it('round-trips: applying the repay lands within 0.002 of the target', () => {
    const cases: Array<[collateral: number, borrowed: number, target: number]> = [
      [1500, 1000, 2.0],
      [1500, 1000, 1.5],
      [10_000, 7_500, 2.5],
      [412.55, 380.12, 1.35],
      [1_000_000, 999_999, 3.0],
      [83.4, 21.9, 4.0],
    ]

    for (const [collateral, borrowed, target] of cases) {
      const repay = exactRepayToReachTargetHf(collateral, borrowed, target)
      const recomputed = healthFactorOf(collateral, borrowed - repay)
      expect(recomputed, `c=${collateral} b=${borrowed} t=${target}`).not.toBeNull()
      expect(Math.abs((recomputed as number) - target)).toBeLessThan(TOLERANCE)
    }
  })

  it('asks for nothing when the account already exceeds the target', () => {
    expect(exactRepayToReachTargetHf(3000, 1000, 2.0)).toBe(0)
    expect(exactRepayToReachTargetHf(2000, 1000, 2.0)).toBe(0)
  })

  it('never asks for more than the outstanding debt', () => {
    // Even a badly underwater account has a reachable target: repaying almost
    // all of the debt leaves a tiny remainder that the collateral covers.
    // c=10, b=1000, t=5 => repay 998, leaving debt 2 and HF exactly 5.
    const repay = exactRepayToReachTargetHf(10, 1000, 5.0)
    expect(repay).toBeLessThanOrEqual(1000)
    expect(repay).toBeCloseTo(998, 6)
    expect(healthFactorOf(10, 1000 - repay)).toBeCloseTo(5, 6)
  })

  it('clamps at the full debt when there is no collateral at all', () => {
    // The only case where the cap can bind. Repaying everything is correct;
    // the account simply has no health factor afterwards.
    expect(exactRepayToReachTargetHf(0, 1000, 2.0)).toBe(1000)
  })

  it('returns zero when there is no debt', () => {
    expect(exactRepayToReachTargetHf(1000, 0, 2.0)).toBe(0)
  })

  it('rejects a non-positive target instead of dividing by zero', () => {
    expect(() => exactRepayToReachTargetHf(1000, 500, 0)).toThrow(/positive/)
    expect(() => exactRepayToReachTargetHf(1000, 500, -1)).toThrow(/positive/)
  })

  it('is monotonic: a higher target needs a larger repayment', () => {
    const a = exactRepayToReachTargetHf(1500, 1000, 1.6)
    const b = exactRepayToReachTargetHf(1500, 1000, 2.0)
    const c = exactRepayToReachTargetHf(1500, 1000, 2.5)
    expect(a).toBeLessThan(b)
    expect(b).toBeLessThan(c)
  })

  it('recovers an at-risk account to the 2.5 floor AGENTS.md requires', () => {
    // Our own mainnet position must stay above HF 2.5. This is the number the
    // Keel reference agent will quote to get there.
    const collateral = 100
    const borrowed = 60 // HF 1.667
    expect(healthFactorOf(collateral, borrowed)).toBeCloseTo(1.667, 2)
    const repay = exactRepayToReachTargetHf(collateral, borrowed, 2.5)
    expect(healthFactorOf(collateral, borrowed - repay)).toBeCloseTo(2.5, 3)
  })
})
