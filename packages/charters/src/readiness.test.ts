import { describe, expect, it } from 'vitest'
import type { Address, PublicClient } from 'viem'
import { readiness, twapTickOf, summarizeChecks, blockedIds, type ReadinessInput } from './readiness.js'
import { CHARTER_CHAINS } from './addresses.js'
import { V2 } from './v2.js'

const OWNER = '0x00000000000000000000000000000000000000aa' as Address
const CHARTER = '0x00000000000000000000000000000000000000cc' as Address
const ORACLE = '0x00000000000000000000000000000000000000dd' as Address
const POOL = '0x00000000000000000000000000000000000000ee' as Address
const QUOTE = '0x00000000000000000000000000000000000000ff' as Address
const M = CHARTER_CHAINS[56].markets[0]! // vUSDT
const COMP = CHARTER_CHAINS[56].comptroller

type Reply = (args: readonly unknown[]) => unknown
/** A chain double: replies keyed by "address:function"; a missing key throws, like a failed read. */
function chain(replies: Record<string, Reply | unknown>): PublicClient {
  return {
    getBlockNumber: async () => 100n,
    readContract: async ({ address, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) => {
      const k = `${address.toLowerCase()}:${functionName}`
      if (!(k in replies)) throw new Error(`no reply for ${k}`)
      const r = replies[k]
      return typeof r === 'function' ? (r as Reply)(args ?? []) : r
    },
  } as unknown as PublicClient
}
const key = (a: string, f: string) => `${a.toLowerCase()}:${f}`
const status = (r: Awaited<ReturnType<typeof readiness>>, id: string) => r.checks.find((c) => c.id === id)?.status

const loan: ReadinessInput = { chainId: 56, kind: 'loan', address: CHARTER, owner: OWNER, status: 'armed', p: { vDebt: M.vToken, budget: '1000', minRepay: '10' }, spent: '0' }
function loanChain(over: Record<string, unknown> = {}) {
  return chain({
    [key(COMP, 'oracle')]: ORACLE,
    [key(ORACLE, 'getUnderlyingPrice')]: 10n ** 18n,
    [key(M.token, 'balanceOf')]: 500n,
    [key(M.token, 'allowance')]: 1000n,
    [key(COMP, 'actionPaused')]: false,
    ...over,
  })
}

describe('readiness: Loan Guard', () => {
  it('everything in place: can act', async () => {
    const r = await readiness(loanChain(), loan)
    expect(r.canAct).toBe('yes')
    expect(r.blockNumber).toBe('100')
    expect(status(r, 'liquidity')).toBe('not_applicable')
  })
  it('Venus pauses repayments: blocked on market', async () => {
    const r = await readiness(loanChain({ [key(COMP, 'actionPaused')]: (a: readonly unknown[]) => a[1] === 3 }), loan)
    expect(r.canAct).toBe('blocked')
    expect(blockedIds(r)).toEqual(['market'])
  })
  it('allowance below the smallest repayment, empty wallet, no price', async () => {
    const r = await readiness(loanChain({ [key(M.token, 'allowance')]: 9n, [key(M.token, 'balanceOf')]: 0n, [key(ORACLE, 'getUnderlyingPrice')]: 0n }), loan)
    expect(blockedIds(r).sort()).toEqual(['allowance', 'funding', 'price'])
  })
  it('budget used up', async () => {
    const r = await readiness(loanChain(), { ...loan, spent: '995' })
    expect(r.checks.find((c) => c.id === 'funding')).toMatchObject({ status: 'blocked' })
  })
  it('a read that fails is unknown, never ok', async () => {
    const c = loanChain(); const replies = c.readContract
    const r = await readiness({ ...c, readContract: async (q: { functionName: string }) => { if (q.functionName === 'actionPaused') throw new Error('rpc'); return replies(q as never) } } as unknown as PublicClient, loan)
    expect(status(r, 'market')).toBe('unknown')
    expect(r.canAct).toBe('unknown')
  })
  it('ended or expired: blocked without reading the chain', async () => {
    const r = await readiness(chain({}), { ...loan, status: 'ended' })
    expect(r).toMatchObject({ canAct: 'blocked', blockNumber: null })
    expect(r.checks).toHaveLength(1)
  })
  it('chain unreadable: unknown', async () => {
    const r = await readiness({ getBlockNumber: async () => { throw new Error('down') } } as unknown as PublicClient, loan)
    expect(r.canAct).toBe('unknown')
  })
})

const yieldIn: ReadinessInput = { chainId: 56, kind: 'yield', address: CHARTER, owner: OWNER, status: 'armed', p: { vToken: M.vToken, minAction: '20', minHealthAfter: '0' } }
function yieldChain(over: Record<string, unknown> = {}) {
  return chain({
    [key(COMP, 'oracle')]: ORACLE,
    [key(ORACLE, 'getUnderlyingPrice')]: 10n ** 18n,
    [key(M.token, 'allowance')]: 1000n,
    [key(M.vToken, 'allowance')]: 1000n,
    [key(COMP, 'actionPaused')]: false,
    [key(M.vToken, 'getCash')]: 10n ** 24n,
    [key(COMP, 'supplyCaps')]: 10n ** 30n,
    [key(M.vToken, 'totalSupply')]: 10n ** 20n,
    [key(M.vToken, 'exchangeRateStored')]: 10n ** 18n,
    ...over,
  })
}

describe('readiness: Yield Sweep', () => {
  it('everything in place; price not needed outside collateral mode', async () => {
    const r = await readiness(yieldChain({ [key(ORACLE, 'getUnderlyingPrice')]: 0n }), yieldIn)
    expect(r.canAct).toBe('yes')
    expect(status(r, 'price')).toBe('not_applicable')
  })
  it('collateral mode needs the price', async () => {
    const r = await readiness(yieldChain({ [key(ORACLE, 'getUnderlyingPrice')]: 0n }), { ...yieldIn, p: { ...yieldIn.p, minHealthAfter: '1100000000000000000' } })
    expect(blockedIds(r)).toEqual(['price'])
  })
  it('no vToken allowance: cannot withdraw', async () => {
    const r = await readiness(yieldChain({ [key(M.vToken, 'allowance')]: 0n }), yieldIn)
    expect(r.checks.find((c) => c.id === 'allowance')?.detail).toMatch(/cannot withdraw/)
  })
  it('withdrawals paused, no free cash, supply cap reached', async () => {
    expect(blockedIds(await readiness(yieldChain({ [key(COMP, 'actionPaused')]: (a: readonly unknown[]) => a[1] === 1 }), yieldIn))).toEqual(['market'])
    expect(blockedIds(await readiness(yieldChain({ [key(M.vToken, 'getCash')]: 5n }), yieldIn))).toEqual(['liquidity'])
    expect(blockedIds(await readiness(yieldChain({ [key(COMP, 'supplyCaps')]: 10n ** 20n }), yieldIn))).toEqual(['market'])
  })
})

const gridIn: ReadinessInput = { chainId: 56, kind: 'grid', address: CHARTER, owner: OWNER, status: 'armed', quote: QUOTE, p: { pool: POOL, twapWindow: '300', maxDeviation: '20', orderQuote: '100', minFillBps: '5000' } }
function poolChain(spot: number, twapTick: number, over: Record<string, unknown> = {}) {
  return chain({
    [key(POOL, 'slot0')]: [0n, spot, 0, 0, 0, 0, true],
    [key(POOL, 'observe')]: [[0n, BigInt(twapTick * 300)], [0n, 0n]],
    [key(POOL, 'liquidity')]: 10n ** 18n,
    [key(QUOTE, 'balanceOf')]: 100n,
    [key(QUOTE, 'allowance')]: 100n,
    ...over,
  })
}

describe('readiness: Grid Band and Range Keeper', () => {
  it('settled price, liquidity, funds: can act; pause not applicable', async () => {
    const r = await readiness(poolChain(-1000, -1010), gridIn)
    expect(r.canAct).toBe('yes')
    expect(status(r, 'market')).toBe('not_applicable')
  })
  it('spot far from the average, no history, no liquidity', async () => {
    expect(blockedIds(await readiness(poolChain(-1000, -1050), gridIn))).toEqual(['price'])
    const noHistory = poolChain(-1000, -1000, { [key(POOL, 'observe')]: () => { throw new Error('OLD') } })
    expect(blockedIds(await readiness(noHistory, gridIn))).toEqual(['price'])
    expect(blockedIds(await readiness(poolChain(-1000, -1000, { [key(POOL, 'liquidity')]: 0n }), gridIn))).toEqual(['liquidity'])
  })
  it('wallet below the minimum fill of one order (50 of 100 at 50%)', async () => {
    expect(blockedIds(await readiness(poolChain(0, 0, { [key(QUOTE, 'balanceOf')]: 49n }), gridIn))).toEqual(['funding'])
    expect(blockedIds(await readiness(poolChain(0, 0, { [key(QUOTE, 'balanceOf')]: 50n }), gridIn))).toEqual([])
  })
  it('range keeper that no longer holds its position', async () => {
    const rangeIn: ReadinessInput = { ...gridIn, kind: 'range', quote: null, positionId: '7', p: { pool: POOL, twapWindow: '600', maxDeviation: '20' } }
    const held = await readiness(poolChain(5, 5, { [key(V2[56].npm, 'ownerOf')]: CHARTER, [key(POOL, 'observe')]: [[0n, 3000n], [0n, 0n]] }), rangeIn)
    expect(held.canAct).toBe('yes')
    const gone = await readiness(poolChain(5, 5, { [key(V2[56].npm, 'ownerOf')]: OWNER, [key(POOL, 'observe')]: [[0n, 3000n], [0n, 0n]] }), rangeIn)
    expect(blockedIds(gone)).toEqual(['position'])
  })
})

describe('readiness: malformed replies', () => {
  it('a position owner that is not an address is unknown, not a crash', async () => {
    const rangeIn: ReadinessInput = { ...gridIn, kind: 'range', quote: null, positionId: '7', p: { pool: POOL, twapWindow: '600', maxDeviation: '20' } }
    const r = await readiness(poolChain(5, 5, { [key(V2[56].npm, 'ownerOf')]: 0n, [key(POOL, 'observe')]: [[0n, 3000n], [0n, 0n]] }), rangeIn)
    expect(status(r, 'position')).toBe('unknown')
  })
})

describe('readiness: a missing or unreadable input is never a yes', () => {
  const rangeIn: ReadinessInput = { ...gridIn, kind: 'range', quote: null, positionId: '7', p: { pool: POOL, twapWindow: '300', maxDeviation: '20' } }
  const cases: Array<[string, ReadinessInput, () => PublicClient, (x: ReadinessInput) => ReadinessInput[]]> = [
    ['loan', loan, () => loanChain(), (x) => [{ ...x, spent: null }, { ...x, spent: 'abc' }]],
    ['yield', yieldIn, () => yieldChain(), () => []],
    ['grid', gridIn, () => poolChain(0, 0), (x) => [{ ...x, quote: null }, { ...x, p: { ...x.p, minFillBps: '0' } }, { ...x, p: { ...x.p, orderQuote: '0' } }]],
    ['range', rangeIn, () => poolChain(5, 5, { [key(V2[56].npm, 'ownerOf')]: CHARTER }), (x) => [{ ...x, positionId: null }, { ...x, positionId: 'seven' }]],
  ]
  for (const [kind, input, client, extra] of cases) {
    it(`${kind}: the complete input reads yes`, async () => { expect((await readiness(client(), input)).canAct).toBe('yes') })
    it(`${kind}: dropping or garbling any one setting reads unknown, with one check`, async () => {
      const variants = [
        ...Object.keys(input.p).flatMap((k) => { const { [k]: _, ...rest } = input.p; return [{ ...input, p: rest }, { ...input, p: { ...input.p, [k]: 'NaN' } }] }),
        ...extra(input),
      ]
      for (const v of variants) {
        const r = await readiness(client(), v)
        expect(r.canAct, JSON.stringify(v.p)).not.toBe('yes')
        if (r.checks[0]!.id === 'term' && r.checks[0]!.status === 'unknown') expect(r.checks).toHaveLength(1)
      }
    })
    it(`${kind}: a wrong-shaped reply to any read is never a yes`, async () => {
      const base = client()
      const seen = new Set<string>()
      await readiness({ ...base, readContract: async (q: { address: string; functionName: string }) => { seen.add(`${q.address.toLowerCase()}:${q.functionName}`); return base.readContract(q as never) } } as unknown as PublicClient, input)
      expect(seen.size).toBeGreaterThan(0)
      for (const target of seen) for (const bad of ['1', undefined, [], { x: 1 }]) {
        const c = { ...base, readContract: async (q: { address: string; functionName: string }) => `${q.address.toLowerCase()}:${q.functionName}` === target ? bad : base.readContract(q as never) } as unknown as PublicClient
        expect((await readiness(c, input)).canAct, `${target} -> ${JSON.stringify(bad)}`).not.toBe('yes')
      }
    })
  }
})

describe('helpers', () => {
  it('twap rounds toward negative infinity like PoolOracle', () => {
    expect(twapTickOf(0n, 3000n, 300)).toBe(10)
    expect(twapTickOf(0n, -3001n, 300)).toBe(-11)
    expect(twapTickOf(0n, -3000n, 300)).toBe(-10)
  })
  it('summary: blocked beats unknown beats yes', () => {
    expect(summarizeChecks([{ id: 'price', status: 'unknown', detail: '' }, { id: 'market', status: 'blocked', detail: '' }])).toBe('blocked')
    expect(summarizeChecks([{ id: 'price', status: 'unknown', detail: '' }, { id: 'market', status: 'ok', detail: '' }])).toBe('unknown')
    expect(summarizeChecks([{ id: 'market', status: 'not_applicable', detail: '' }])).toBe('yes')
  })
})
