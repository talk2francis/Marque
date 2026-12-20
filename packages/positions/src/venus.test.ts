import { describe, it, expect, vi } from 'vitest'
import type { PublicClient } from 'viem'
import { exactRepayToReachTargetHf, healthFactorOf, liquidationOf, venusReader } from './venus.js'

describe('pinned Venus reads', () => {
  it('starts the six independent batches together and preserves all account math at the supplied block', async () => {
    const account = `0x${'1'.repeat(40)}` as const
    const market = `0x${'2'.repeat(40)}` as const
    const underlying = `0x${'3'.repeat(40)}` as const
    const oracle = `0x${'4'.repeat(40)}` as const
    const wad = 10n ** 18n, blockNumber = 123456789n
    let started = 0
    let initial = 0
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
      // getAccountLiquidity: liquidity 2000 * 0.85 - 800 = 900, no shortfall.
      if (args.functionName === 'getAccountLiquidity') return [0n, 900n * wad, 0n]
      if (args.functionName === 'decimals') return 18
      if (args.functionName === 'symbol') return 'USDT'
      throw Error('Unexpected contract read')
    })
    const multicall = vi.fn(async (args: { contracts: Array<{ functionName: string; abi: ReadonlyArray<{ outputs?: readonly unknown[] }> }>; blockNumber: bigint; allowFailure: boolean }) => {
      expect(args.blockNumber).toBe(blockNumber)
      expect(args.allowFailure).toBe(true)
      started++
      if (started === 6) release()
      await barrier
      const results: Record<string, unknown> = {
        getAccountSnapshot: [0n, 1000n * wad, 400n * wad, wad],
        markets: [true, 8n * wad / 10n, false], getUnderlyingPrice: 2n * wad,
        symbol: 'vUSDT', underlying,
      }
      const c = args.contracts[0]!
      // The seven-field market record (liquidation threshold 0.85) is read with its own ABI.
      if (c.functionName === 'markets' && c.abi[0]?.outputs?.length === 7) return [{ status: 'success', result: [true, 8n * wad / 10n, false, 85n * wad / 100n, 11n * wad / 10n, 0n, true] }]
      return [{ status: 'success', result: results[c.functionName] }]
    })
    const result = await venusReader(account, { blockNumber, client: { readContract, multicall } as unknown as PublicClient })
    expect(multicall).toHaveBeenCalledTimes(6)
    expect(result.ok).toBe(true)
    if (!result.ok) throw Error(result.error)
    expect(result.data.weightedCollateralUsd.value).toBe(1600)
    expect(result.data.totalBorrowedUsd.value).toBe(800)
    expect(result.data.healthFactor?.value).toBe(2)
    expect(result.data.markets[0]).toMatchObject({ supplied: 1000, borrowed: 400, collateralFactor: 0.8, priceUsd: 2, liquidationPriceUsd: 1, liquidationThreshold: 0.85 })
    expect(result.data.unreadMarkets).toBe(0)
    expect(result.data.liquidation).toMatchObject({ weightedUsd: 1700, chainExcessUsd: 900, agrees: true })
    expect(result.data.liquidation?.health).toBeCloseTo(2.125, 9)
  })
})

describe('liquidationOf', () => {
  const liq = (liquidity: number, shortfall: number) => [0n, BigInt(liquidity) * 10n ** 16n, BigInt(shortfall) * 10n ** 16n] as const
  const m = [{ suppliedUsd: 1000, liquidationThreshold: 0.6 }, { suppliedUsd: 500, liquidationThreshold: 0.8 }]
  it('agrees with the comptroller when the threshold sums match its account liquidity', () => {
    // 600 + 400 - 700 = 300 dollars of excess, given in cents.
    expect(liquidationOf(m, 700, 0, liq(30000, 0))).toMatchObject({ weightedUsd: 1000, agrees: true })
    expect(liquidationOf(m, 1100, 0, liq(0, 10000))).toMatchObject({ chainExcessUsd: -100, agrees: true })
  })
  it('does not agree when the chain answers differently (an e-mode pool, a rule not modelled)', () => {
    expect(liquidationOf(m, 700, 0, liq(40000, 0))?.agrees).toBe(false)
  })
  it('does not agree when a market could not be read', () => {
    expect(liquidationOf(m, 700, 1, liq(30000, 0))?.agrees).toBe(false)
  })
  it('is null without every threshold or without the comptroller answer', () => {
    expect(liquidationOf([{ suppliedUsd: 1, liquidationThreshold: null }], 0, 0, liq(0, 0))).toBeNull()
    expect(liquidationOf(m, 700, 0, null)).toBeNull()
    expect(liquidationOf(m, 700, 0, [1n, 0n, 0n])).toBeNull()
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
