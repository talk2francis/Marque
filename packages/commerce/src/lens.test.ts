import { describe, expect, it } from 'vitest'
import fx from './__fixtures__/deliverables-v4.json'
import { normalizeAnswer, unwrapAnswer } from './lens.js'

const a = fx.answers as Record<string, { category: string; content: unknown }>
const lens = (name: string) => normalizeAnswer(a[name]!.category, a[name]!.content)

describe('Result Lens normaliser on real deliveries', () => {
  it('keeps reported supply APYs separate from net APR and preserves valid zero rates',()=>{
    const result=normalizeAnswer('yield',{result:{plan:{best_available:{symbol:'vUSDT',supply_apy_pct:4.2},ranked:[{symbol:'vUSDT',supply_apy_pct:4.2,available_liquidity_usd:1000},{symbol:'vUSD',supply_apy_pct:0,available_liquidity_usd:0},{symbol:'malformed',supply_apy_pct:'not a number'}]}}})
    expect(result.kind).toBe('yield')
    if(result.kind!=='yield')throw Error('wrong category')
    expect(result.observedApys).toEqual([{venue:'vUSDT',apyPct:4.2,availableLiquidityUsd:1000},{venue:'vUSD',apyPct:0,availableLiquidityUsd:0}])
    expect(result.netAprPct).toBeNull();expect(result.grossAprPct).toBeNull();expect(result.recommend).toBeNull()
  })
  it('draws labelled supply APYs without a linked job category; does not guess from a service name or malformed ranking', () => {
    const content={service:'yield_plan',result:{plan:{ranked:[{symbol:'vUSDT',supply_apy_pct:4.2}]}}}
    const result=normalizeAnswer(null,content)
    expect(result.kind).toBe('yield')
    if(result.kind!=='yield')throw Error('wrong picture')
    expect(result.observedApys).toEqual([{venue:'vUSDT',apyPct:4.2,availableLiquidityUsd:null}])
    expect(result.netAprPct).toBeNull();expect(result.grossAprPct).toBeNull()
    expect(normalizeAnswer(null,{service:'yield_plan'}).kind).toBe('generic')
    expect(normalizeAnswer(null,{ranked:[{symbol:'vUSDT',supply_apy_pct:'unknown'}]}).kind).toBe('generic')
    expect(normalizeAnswer(null,{ranked:[{symbol:'vUSDT',supply_apy_pct:'1e999'}]}).kind).toBe('generic')
    expect(normalizeAnswer(null,{ranked:[]}).kind).toBe('generic')
    expect(normalizeAnswer('health_factor',content).kind).toBe('health_factor')
  })
  it('health factor: Keel (reference engine shape)', () => {
    const l = lens('Keel')
    expect(l).toMatchObject({ kind: 'health_factor', healthFactor: 1.088, target: 2.5, collateralSymbol: 'BTCB' })
    expect(l.kind === 'health_factor' && l.repayUsd).toBeCloseTo(6775.56, 1)
    expect(l.meta.block).toBe('129357711')
  })
  it('health factor: an account with no Venus position says so instead of a number', () => {
    const l = lens('Brain on BNB — Venus Health Factor Monitor')
    expect(l).toMatchObject({ kind: 'health_factor', healthFactor: null, hasPosition: false })
    expect(l.meta.note).toMatch(/entered no Venus markets/)
  })
  it('rebalancing: one position (Bound) and a wallet of positions (Range-1)', () => {
    const b = lens('Bound')
    expect(b.kind === 'rebalancing' && b.positions[0]).toMatchObject({ id: '7637521', current: -57856, inRange: true, proposed: [-59680, -56040], tickSpacing: 10, feeTier: 500 })
    const r = lens('Mandate Range-1')
    expect(r.kind === 'rebalancing' && r.positions.length).toBeGreaterThan(2)
    expect(r.kind === 'rebalancing' && r.positions[0]).toMatchObject({ id: '7367162', range: [-66092, -66062], inRange: false, proposed: [-66280, -66070], feeTier: 100 })
  })
  it('grid: Lattice levels and Grid-1 signal with its track record', () => {
    const l = lens('Lattice')
    expect(l.kind === 'grid' && l.spacing).toBe('geometric')
    expect(l.kind === 'grid' && l.levels.length).toBeGreaterThan(5)
    const g = lens('Mandate Grid-1')
    expect(g).toMatchObject({ kind: 'grid' })
    expect(g.kind === 'grid' && g.signal).toMatch(/sell/)
    expect(g.kind === 'grid' && g.record?.fills).toBe(5)
  })
  it('yield: Sluicegate venue, net APR, sources and switching cost', () => {
    const y = lens('Sluicegate')
    expect(y).toMatchObject({ kind: 'yield', recommend: true, venue: 'venus', sizeUsd: 1000 })
    expect(y.kind === 'yield' && y.sources.length).toBe(2)
    expect(y.kind === 'yield' && y.switching.gasUsd).toBeCloseTo(0.0437, 4)
  })
  it('security: Redcell verdict, counts and limitations', () => {
    const s = lens('Redcell')
    expect(s).toMatchObject({ kind: 'security', symbol: 'WBNB', proxy: false })
    expect(s.meta.limitations.length).toBe(3)
  })
  it('unknown shapes become generic, never guessed', () => {
    expect(normalizeAnswer(null, { hello: 'world' }).kind).toBe('generic')
    expect(normalizeAnswer('health_factor', 'not json').kind).toBe('generic')
    expect(unwrapAnswer({ answer: { x: 1 }, job: { id: 1 } })).toMatchObject({ x: 1, job: { id: 1 } })
  })
})

describe('health factor answer with no position', () => {
  it('reads as health factor, not generic (Vitals shape)', () => {
    const l = normalizeAnswer(null, { healthFactor: null, status: 'no_position', hasPosition: false, repayUsdToReachTarget: 0, targetHealthFactor: 2, account: '0x893Ce167AACEf83F2b6cCA8BA51d593d797c88Bc', blockNumber: 129551580 })
    expect(l.kind).toBe('health_factor')
    expect((l as { hasPosition: boolean | null }).hasPosition).toBe(false)
  })
})

describe('health factor answers on Venus\'s liquidation line (MCS-HF-2, 21 Dec 2026)', () => {
  const keel = {
    healthFactor: 1.778, primaryCollateralSymbol: 'BNB', primaryCollateralFactor: 0.8, primaryLiquidationPriceUsd: 281.25, repayUsdToReachTarget: 100,
    liquidationHealthFactor: 1.7, primaryLiquidationThreshold: 0.85, primaryLiquidationPriceAtThresholdUsd: 294.12, repayUsdToReachTargetLiquidationHealth: 150, targetHealthFactor: 2,
  }
  it('prefers the liquidation fields and never mixes in the borrow-limit ones', () => {
    const l = normalizeAnswer('health_factor', keel) as Record<string, unknown>
    expect(l).toMatchObject({ healthBasis: 'liquidation', healthFactor: 1.7, repayUsd: 150, liquidationPriceUsd: 294.12, liquidationThreshold: 0.85 })
    const partial = normalizeAnswer('health_factor', { ...keel, repayUsdToReachTargetLiquidationHealth: undefined, primaryLiquidationPriceAtThresholdUsd: undefined }) as Record<string, unknown>
    expect(partial).toMatchObject({ healthBasis: 'liquidation', repayUsd: null, liquidationPriceUsd: null })
  })
  it('a plain health factor keeps its basis unstated, and an answer with only the liquidation field is recognised', () => {
    expect(normalizeAnswer('health_factor', { healthFactor: 1.5, repayUsdToReachTarget: 10 })).toMatchObject({ healthBasis: 'unstated', healthFactor: 1.5, repayUsd: 10 })
    expect(normalizeAnswer(null, { liquidationHealthFactor: 1.2 })).toMatchObject({ kind: 'health_factor', healthBasis: 'liquidation', healthFactor: 1.2 })
  })
})
