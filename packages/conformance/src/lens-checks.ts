import { archiveClient, publicClient } from '@marque/chain'
import { venusReader, healthFactorOf, yieldReader, pancakeV3Reader, type VenusAccount } from '@marque/positions'
import { HF2, GRID, YIELD } from './tolerances.js'

/**
 * Marque's chain checks of an answer already read into its category's shape (the Result Lens, packages/commerce lens.ts).
 * Shared by the Job Room (a delivered answer) and the daily check call (check.ts). Each check is the Standard's assertion
 * with the Standard's tolerance: a recomputation from BNB Chain at the block the answer names (archive reads), or a pure
 * arithmetic assertion on the answer itself, and says which it is. The shapes below are the Lens fields a check reads.
 */

export type CheckState = 'match' | 'differs' | 'holds' | 'fails' | 'unavailable'
export interface LensCheck { key: string; label: string; state: CheckState; agent: string | null; marque: string | null; how: 'chain' | 'arithmetic'; detail: string | null }

export interface HfAnswer { kind: 'health_factor'; account: string | null; healthFactor: number | null; healthBasis?: 'liquidation' | 'unstated'; target: number | null; repayUsd: number | null; collateralSymbol: string | null; liquidationPriceUsd: number | null }
export interface RebAnswer { kind: 'rebalancing'; owner: string | null; positions: Array<{ id: string | null; feeTier: number | null; tickSpacing: number | null; current: number | null; range: [number, number] | null; inRange: boolean | null; proposed: [number, number] | null }> }
export interface GridAnswer { kind: 'grid'; spacing: string | null; levels: Array<{ price: number; allocationUsd: number | null }>; lower: number | null; upper: number | null; stop: number | null; capitalUsd: number | null }
export interface YieldAnswer { kind: 'yield'; venue: string | null; asset: string | null; netAprPct: number | null; grossAprPct: number | null; sources: Array<{ value?: number | null; label: string }> }
export type CheckableAnswer = HfAnswer | RebAnswer | GridAnswer | YieldAnswer | { kind: string }

/** PancakeSwap V3 tick spacing by fee tier (hundredths of a basis point). */
export const TICK_SPACING: Record<number, number> = { 100: 1, 500: 10, 2500: 50, 10000: 200 }

const f = (v: number | null | undefined, dp = 3) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(dp)).toLocaleString('en-US', { maximumFractionDigits: dp }))
const ADDR = /0x[0-9a-fA-F]{40}/

/**
 * Health-factor checks on one line per answer (MCS-HF-2, 21 Dec 2026). Every field of an answer (health, repay and
 * liquidation price) is compared on the same line, chosen once by `pickHfBasis`:
 * - an answer that names Venus's liquidation line (MCS-HF-2 fields) is compared with it, and only when Marque's sum agreed
 *   with the Comptroller's getAccountLiquidity at that block; otherwise every check is unavailable;
 * - a plain health factor whose basis the answer does not name is compared on whichever of Venus's two lines its health
 *   factor is nearer to (the liquidation line on a tie), the liquidation line only when confirmed.
 * A match on the borrow limit is labelled as such and is never shown as liquidation health. These checks feed the daily
 * check call and the Job Room, not Warrants: a Warrant needs a stored MCS-HF-2 pass (tests/mcs-hf-2.ts).
 */
export interface HfLine { basis: 'liquidation' | 'borrow-limit'; name: string; label: string; weighted: number; debt: number; health: number | null; liqPrice: (symbol: string) => number | null }

/**
 * The one line an answer is compared on. `liquidation` is undefined when Venus's liquidation line is not confirmed at the
 * block. Null when nothing can be compared (an answer on the liquidation line while that line is unconfirmed).
 * Shared with the live recheck (apps/web/lib/recheck-compare.ts) so both choose the same way.
 */
export function pickHfBasis(stated: 'liquidation' | 'unstated', statedHf: number | null, liquidation: { health: number | null } | undefined, limitHealth: number | null): 'liquidation' | 'borrow-limit' | null {
  if (stated === 'liquidation') return liquidation ? 'liquidation' : null
  if (!liquidation) return 'borrow-limit'
  if (statedHf === null || liquidation.health === null && limitHealth === null) return 'liquidation'
  if (liquidation.health === null) return 'borrow-limit'
  if (limitHealth === null) return 'liquidation'
  return Math.abs(limitHealth - statedHf) < Math.abs(liquidation.health - statedHf) ? 'borrow-limit' : 'liquidation'
}

export function hfLines(d: VenusAccount): { liquidation: HfLine | undefined; limit: HfLine } {
  const l = d.liquidation && d.liquidation.agrees ? d.liquidation : null
  const sym = (s: string) => d.markets.find((x) => x.underlyingSymbol.toUpperCase() === s.toUpperCase())
  const liquidation: HfLine | undefined = l ? {
    basis: 'liquidation', name: 'liquidation line (thresholds, VAI as debt)', label: 'Liquidation health', weighted: l.weightedUsd, debt: l.debtUsd,
    health: l.health, liqPrice: (s) => sym(s)?.liquidationPriceAtThresholdUsd ?? null,
  } : undefined
  const limit: HfLine = {
    basis: 'borrow-limit', name: 'borrow limit (collateral factors)', label: 'Health factor on the borrow limit', weighted: d.weightedCollateralUsd.value, debt: d.totalBorrowedUsd.value,
    health: d.healthFactor === null ? null : d.healthFactor.value, liqPrice: (s) => sym(s)?.liquidationPriceUsd ?? null,
  }
  return { liquidation, limit }
}

export async function hfChecks(l: HfAnswer, task: string | null, block: bigint | null): Promise<LensCheck[]> {
  const account = (l.account && ADDR.test(l.account) ? l.account : task?.match(ADDR)?.[0]) as `0x${string}` | undefined
  if (!account || l.healthFactor === null) return []
  const client = (block ? archiveClient() : null) ?? publicClient()
  const read = await venusReader(account, { client, ...(block ? { blockNumber: block } : {}) }).catch(() => null)
  if (!read || !read.ok) return [{ key: 'hf', label: 'Health factor', state: 'unavailable', agent: f(l.healthFactor), marque: null, how: 'chain', detail: 'Venus could not be read at that block.' }]
  return hfChecksOn(l, read.data)
}

/** Pure: the checks of one answer against one Venus reading, every field on the one line `pickHfBasis` chose. */
export function hfChecksOn(l: HfAnswer, d: VenusAccount): LensCheck[] {
  if (l.healthFactor === null) return []
  const stated = l.healthBasis ?? 'unstated'
  const { liquidation, limit } = hfLines(d)
  const basis = pickHfBasis(stated, l.healthFactor, liquidation, limit.health)
  if (basis === null) {
    return [{ key: 'hf', label: 'Liquidation health', state: 'unavailable', agent: f(l.healthFactor), marque: null, how: 'chain', detail: 'Venus\'s liquidation line could not be confirmed against the Comptroller\'s getAccountLiquidity at that block, so no field of this answer is compared.' }]
  }
  const line = basis === 'liquidation' ? liquidation! : limit
  const note = stated === 'unstated'
    ? (liquidation ? '; the answer did not name its basis and is compared on the line its health factor is nearer to' : '; the liquidation line could not be confirmed at that block, so the answer is compared on the borrow limit')
    : ''
  const out: LensCheck[] = []
  const hfTol = HF2.LIQUIDATION_HEALTH.value!
  const statedHf = l.healthFactor
  out.push({
    key: 'hf', label: line.label, state: line.health === null ? 'unavailable' : Math.abs(line.health - statedHf) <= hfTol ? 'match' : 'differs',
    agent: f(statedHf), marque: line.health === null ? null : f(line.health), how: 'chain',
    detail: line.health === null ? 'Venus Comptroller, ' + line.name + ': the account carries no debt on this line' + note : 'Venus Comptroller, ' + line.name + ', tolerance ' + hfTol + note,
  })
  const target = l.target
  if (target && l.repayUsd !== null) {
    const repay = l.repayUsd
    const after = healthFactorOf(line.weighted, Math.max(line.debt - repay, 0))
    // Repay nothing is the right answer when the account already sits at or above the target.
    const already = repay === 0 && line.health !== null && line.health >= target
    const reached = after !== null && Math.abs(after - target) <= HF2.REPAY_AMOUNT.value!
    out.push({
      key: 'repay', label: 'Repay to reach ' + target, state: already || reached ? 'match' : after !== null ? 'differs' : 'unavailable',
      agent: '$' + f(repay, 2), marque: already ? 'nothing, ' + f(line.health) + ' is above it' : after !== null ? f(after) + ' after it' : null, how: 'chain',
      detail: 'The agent\u2019s repay applied to the account Marque read, on the ' + line.name + ', compared with the target',
    })
  }
  const symbol = l.collateralSymbol
  const statedPrice = l.liquidationPriceUsd
  if (statedPrice !== null && symbol) {
    const p = line.liqPrice(symbol)
    const pct = HF2.LIQUIDATION_PRICE_PCT.value!
    if (p) out.push({ key: 'liq', label: symbol + ' liquidation price', state: Math.abs(p - statedPrice) / p * 100 <= pct ? 'match' : 'differs', agent: '$' + f(statedPrice, 2), marque: '$' + f(p, 2), how: 'chain', detail: line.name + ', tolerance ' + pct + '%' })
  }
  return out
}

export async function rebChecks(l: RebAnswer, block: bigint | null): Promise<LensCheck[]> {
  const out: LensCheck[] = []
  for (const p of l.positions.slice(0, 6)) {
    const name = `#${p.id ?? '?'}`
    const spacing = p.tickSpacing ?? (p.feeTier !== null ? TICK_SPACING[p.feeTier] ?? null : null)
    if (p.proposed && spacing) {
      const ok = p.proposed.every((t) => t % spacing === 0)
      out.push({ key: `spacing-${p.id}`, label: `${name} proposed ticks on the pool's grid`, state: ok ? 'holds' : 'fails', agent: `${p.proposed[0]} to ${p.proposed[1]}`, marque: `multiples of ${spacing}`, how: 'arithmetic', detail: 'PancakeSwap V3 only accepts ticks that are multiples of the tick spacing' })
    }
    if (p.range && p.current !== null && p.inRange !== null) {
      const inside = p.current >= p.range[0] && p.current < p.range[1]
      out.push({ key: `inrange-${p.id}`, label: `${name} in range`, state: inside === p.inRange ? 'holds' : 'fails', agent: p.inRange ? 'in range' : 'out of range', marque: inside ? 'tick inside the range' : 'tick outside the range', how: 'arithmetic', detail: `tick ${p.current} against ${p.range[0]} to ${p.range[1]}` })
    }
    if (p.proposed && p.current !== null) {
      const covers = p.current >= p.proposed[0] && p.current < p.proposed[1]
      out.push({ key: `covers-${p.id}`, label: `${name} new range covers the price`, state: covers ? 'holds' : 'fails', agent: `${p.proposed[0]} to ${p.proposed[1]}`, marque: `price tick ${p.current}`, how: 'arithmetic', detail: null })
    }
  }
  // The current tick against the pool at the answer's block, for a single named position with an owner.
  const one = l.positions[0]
  if (l.positions.length === 1 && one?.id && one.current !== null && l.owner && ADDR.test(l.owner)) {
    const client = (block ? archiveClient() : null) ?? publicClient()
    const read = await pancakeV3Reader(l.owner as `0x${string}`, { client, tokenId: BigInt(one.id), ...(block ? { blockNumber: block } : {}) }).catch(() => null)
    const pos = read && read.ok ? read.data.positions.find((x) => String(x.tokenId) === one.id) : null
    const tick = pos ? pos.tickCurrent : null
    if (tick !== null) out.unshift({ key: 'tick', label: `#${one.id} current tick`, state: tick === one.current ? 'match' : 'differs', agent: String(one.current), marque: String(tick), how: 'chain', detail: 'pool slot0, exact' })
  }
  return out
}

export function gridChecks(l: GridAnswer): LensCheck[] {
  const out: LensCheck[] = []
  const lv = l.levels
  if (lv.length >= 3) {
    const geometric = (l.spacing ?? '').toLowerCase().startsWith('geo')
    const steps = lv.slice(1).map((x, i) => (geometric ? x.price / lv[i]!.price : x.price - lv[i]!.price))
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length
    const worst = Math.max(...steps.map((s) => Math.abs(s - mean) / Math.abs(mean) * 100))
    out.push({ key: 'spacing', label: `${geometric ? 'Geometric' : 'Arithmetic'} spacing is even`, state: worst <= GRID.SPACING_PCT.value! ? 'holds' : 'fails', agent: `${lv.length} levels`, marque: `largest deviation ${f(worst, 2)}%`, how: 'arithmetic', detail: `tolerance ${GRID.SPACING_PCT.value}%` })
  }
  if (lv.length && l.lower !== null && l.upper !== null) {
    const inside = lv.every((x) => x.price >= l.lower! * 0.9999 && x.price <= l.upper! * 1.0001)
    out.push({ key: 'bounds', label: 'Every level inside the bounds', state: inside ? 'holds' : 'fails', agent: `${f(l.lower, 2)} to ${f(l.upper, 2)}`, marque: `${f(lv[0]!.price, 2)} to ${f(lv[lv.length - 1]!.price, 2)}`, how: 'arithmetic', detail: null })
  }
  const alloc = lv.reduce((s, x) => s + (x.allocationUsd ?? 0), 0)
  if (alloc > 0 && l.capitalUsd !== null) out.push({ key: 'alloc', label: 'Allocations fit the capital', state: alloc <= l.capitalUsd * (1 + GRID.ALLOCATION_OVER_CAPITAL.value! / 100) ? 'holds' : 'fails', agent: `$${f(alloc, 2)} allocated`, marque: `$${f(l.capitalUsd, 2)} capital`, how: 'arithmetic', detail: null })
  if (l.stop !== null && lv.length) out.push({ key: 'stop', label: 'No level at or below the stop', state: lv.every((x) => x.price > l.stop!) ? 'holds' : 'fails', agent: `stop ${f(l.stop, 2)}`, marque: `lowest level ${f(lv[0]!.price, 2)}`, how: 'arithmetic', detail: null })
  return out
}

export async function yieldChecks(l: YieldAnswer, block: bigint | null): Promise<LensCheck[]> {
  const out: LensCheck[] = []
  if (l.netAprPct !== null && l.grossAprPct !== null) out.push({ key: 'net', label: 'Net APR is not above gross', state: l.netAprPct <= l.grossAprPct + 1e-9 ? 'holds' : 'fails', agent: `${f(l.netAprPct, 2)}% net`, marque: `${f(l.grossAprPct, 2)}% gross`, how: 'arithmetic', detail: 'switching costs can only lower the return' })
  if (l.sources.length) out.push({ key: 'sources', label: 'Every APR names its source', state: l.sources.every((s) => s.label !== 'source not stated') ? 'holds' : 'fails', agent: `${l.sources.length} sources`, marque: null, how: 'arithmetic', detail: null })
  // The gross rate as stated, or, when the answer gives it only as a cited Venus source, that source's value.
  const gross = l.grossAprPct ?? l.sources.find((x) => typeof x.value === 'number' && /venus/i.test(x.label))?.value ?? null
  if ((l.venue ?? '').toLowerCase().includes('venus') && gross !== null) {
    const asset = (l.asset ?? l.sources.map((s) => s.label.match(/\bv?(USDT|USDC|FDUSD|DAI|TUSD)\b/i)?.[1]).find(Boolean) ?? 'USDT').toUpperCase().replace(/^V/, '')
    const client = (block ? archiveClient() : null) ?? publicClient()
    const read = await yieldReader({ client, ...(block ? { blockNumber: block } : {}) }).catch(() => null)
    const venue = read && read.ok ? read.data.venues.find((v) => v.underlyingSymbol.toUpperCase() === asset) : null
    const apr = venue ? venue.grossApr.value : null
    if (apr !== null) out.push({ key: 'apr', label: `Venus ${asset} supply APR`, state: Math.abs(apr - gross) * 100 <= YIELD.NET_APR_BPS.value! ? 'match' : 'differs', agent: `${f(gross, 3)}%`, marque: `${f(apr, 3)}%`, how: 'chain', detail: `tolerance ${YIELD.NET_APR_BPS.value} bps` })
  }
  return out
}

/** Every check that applies to this answer, at `block` (the block the answer names) or at the head when it names none. */
export async function checksFor(l: CheckableAnswer, task: string | null, block: bigint | null): Promise<LensCheck[]> {
  return (l.kind === 'health_factor' ? hfChecks(l as HfAnswer, task, block)
    : l.kind === 'rebalancing' ? rebChecks(l as RebAnswer, block)
      : l.kind === 'grid' ? Promise.resolve(gridChecks(l as GridAnswer))
        : l.kind === 'yield' ? yieldChecks(l as YieldAnswer, block) : Promise.resolve([])).catch(() => [] as LensCheck[])
}
