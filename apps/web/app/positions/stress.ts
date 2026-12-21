import type { PositionsResponse, V3Position } from './types'

/**
 * "If BNB moves" (UI pack 4.3): what every position on an address is worth when the BNB price moves by a percentage,
 * worked out from the figures the positions API read from chain. Pure and deterministic, so it is tested without a
 * browser. The one stated assumption: every token that is not a stablecoin moves by the same percentage as BNB, and
 * stablecoins stay at $1. Nothing here estimates; a figure that cannot be worked out from the read is null.
 */

/** Stablecoins held at $1 in the scenario. Any other symbol moves with BNB. */
export const STABLES: ReadonlySet<string> = new Set(['USDT', 'USDC', 'FDUSD', 'BUSD', 'DAI', 'TUSD', 'USD1', 'U', 'LISUSD', 'USDE'])
export const isStable = (symbol: string): boolean => STABLES.has(symbol.toUpperCase())
/** The asset a price speaks of: wrapped BNB is BNB. */
export const priceName = (symbol: string): string => (symbol.toUpperCase() === 'WBNB' ? 'BNB' : symbol)
const isBnb = (symbol: string) => priceName(symbol).toUpperCase() === 'BNB'

/** The slider's range, in percent of today's BNB price. */
export const MOVE_MIN = -50
export const MOVE_MAX = 50
export const MOVE_STEP = 0.5

/**
 * Venus liquidates at health 1.00; the repay target is 1.50 (UI pack 4.4). The person's line (LOAN_LINE) and the
 * dust floor (DUST_USD) come from @marque/positions; the server page passes them in, so this module (which runs in
 * the browser too) never pulls the chain readers into the client bundle.
 */
export const LIQUIDATION_HF = 1
export const TARGET_HF = 1.5

// ---- PancakeSwap v3 ------------------------------------------------------------------------------------------

export interface LpAmounts { x: number; y: number; inRange: boolean }

/**
 * Token amounts of a v3 range with liquidity L between prices a and b (token1 per token0) at price p.
 * Below the range it holds only token0, above it only token1. Ported from `lp` in the reference (PosAB).
 */
export function lpAmounts(L: number, a: number, b: number, p: number): LpAmounts {
  const s = Math.sqrt(p), sa = Math.sqrt(a), sb = Math.sqrt(b)
  if (p <= a) return { x: L * (1 / sa - 1 / sb), y: 0, inRange: false }
  if (p >= b) return { x: 0, y: L * (sb - sa), inRange: false }
  return { x: L * (1 / s - 1 / sb), y: L * (s - sa), inRange: true }
}

/** Value of the range in token1 at price p: x * p + y. */
export function lpValue(L: number, a: number, b: number, p: number): number {
  const r = lpAmounts(L, a, b, p)
  return r.x * p + r.y
}

/**
 * The range's liquidity, worked back from the amounts the reader returned (the API does not carry L). In range both
 * sides give L; the larger side is used for precision. Null when the amounts carry nothing.
 */
export function lpLiquidity(amount0: number, amount1: number, a: number, b: number, p: number): number | null {
  if (!(a > 0) || !(b > a) || !(p > 0)) return null
  const s = Math.sqrt(p), sa = Math.sqrt(a), sb = Math.sqrt(b)
  if (p <= a) return amount0 > 0 ? amount0 / (1 / sa - 1 / sb) : null
  if (p >= b) return amount1 > 0 ? amount1 / (sb - sa) : null
  const from0 = amount0 > 0 ? amount0 / (1 / s - 1 / sb) : null
  const from1 = amount1 > 0 ? amount1 / (s - sa) : null
  if (from0 === null) return from1
  if (from1 === null) return from0
  // The side holding more value (in token1) carries less rounding.
  return amount0 * p >= amount1 ? from0 : from1
}

/** One range, ready to be valued at any BNB move. Prices are token1 per token0 unless named Usd. */
export interface LpModel {
  tokenId: string
  token0: string
  token1: string
  fee: number
  L: number
  a: number
  b: number
  p0: number
  /** USD price of each token now. */
  u0: number
  u1: number
  stable0: boolean
  stable1: boolean
  /** The token whose price the range is about, and the dollar side, when there is one. */
  volatile: string | null
  stable: string | null
  /** The range and the price now, in dollars per `volatile`, when the other side is a stablecoin. */
  lowUsd: number | null
  highUsd: number | null
  nowUsd: number | null
  feesUsd: number
  rangePosition: number
  inRangeNow: boolean
}

/** USD prices the read already knows, by symbol, from spot balances and Venus markets (WBNB shares BNB's). */
export function knownPrices(r: PositionsResponse): Map<string, number> {
  const m = new Map<string, number>()
  const put = (sym: string, p: number | null | undefined) => {
    if (typeof p !== 'number' || !(p > 0) || !Number.isFinite(p)) return
    const k = priceName(sym).toUpperCase()
    if (!m.has(k)) m.set(k, p)
  }
  for (const mk of r.venus.markets) put(mk.symbol, mk.priceUsd)
  for (const b of r.spot.balances) put(b.symbol, b.priceUsd)
  return m
}

export function lpModel(p: V3Position, prices: Map<string, number>): LpModel | null {
  const a = p.priceLower, b = p.priceUpper, p0 = p.priceCurrent
  if (!(a > 0) || !(b > a) || !(p0 > 0)) return null
  const L = lpLiquidity(p.amount0, p.amount1, a, b, p0)
  if (L === null || !(L > 0)) return null
  const stable0 = isStable(p.token0), stable1 = isStable(p.token1)
  let u0: number | null = null, u1: number | null = null
  if (stable0 && stable1) { u0 = 1; u1 = 1 }
  else if (stable1) { u1 = 1; u0 = p0 }
  else if (stable0) { u0 = 1; u1 = 1 / p0 }
  else {
    const k0 = prices.get(priceName(p.token0).toUpperCase()), k1 = prices.get(priceName(p.token1).toUpperCase())
    if (k0) { u0 = k0; u1 = k0 / p0 } else if (k1) { u1 = k1; u0 = k1 * p0 }
  }
  if (u0 === null || u1 === null) return null
  const volatile = stable1 && !stable0 ? p.token0 : stable0 && !stable1 ? p.token1 : null
  const stable = volatile === null ? null : stable1 ? p.token1 : p.token0
  // Dollars per volatile token: token1-per-token0 when token1 is the dollar, its inverse when token0 is.
  const lowUsd = volatile === null ? null : stable1 ? a : 1 / b
  const highUsd = volatile === null ? null : stable1 ? b : 1 / a
  const nowUsd = volatile === null ? null : stable1 ? p0 : 1 / p0
  return {
    tokenId: p.tokenId, token0: p.token0, token1: p.token1, fee: p.fee, L, a, b, p0, u0, u1, stable0, stable1,
    volatile, stable, lowUsd, highUsd, nowUsd,
    feesUsd: p.fees0 * u0 + p.fees1 * u1,
    rangePosition: stable0 && !stable1 ? 1 - p.rangePosition : p.rangePosition,
    inRangeNow: p.inRange,
  }
}

/** A range at a BNB move of k (1 = now): its amounts, value in dollars, and the volatile token's price. */
export function lpAt(m: LpModel, k: number): { x: number; y: number; valueUsd: number; inRange: boolean; pool: number; volatileUsd: number | null } {
  const u0 = m.u0 * (m.stable0 ? 1 : k), u1 = m.u1 * (m.stable1 ? 1 : k)
  const pool = u0 / u1
  const r = lpAmounts(m.L, m.a, m.b, pool)
  return { x: r.x, y: r.y, valueUsd: r.x * u0 + r.y * u1, inRange: r.inRange, pool, volatileUsd: m.nowUsd === null ? null : m.nowUsd * k }
}

// ---- Venus ---------------------------------------------------------------------------------------------------

/**
 * Which weights a loan is read with. `liquidation`: each market's liquidation threshold, used only when the sum
 * matches the comptroller's own getAccountLiquidity (so liquidation figures are Venus's own line). `borrow-limit`:
 * collateral factors, the borrow limit, which is never presented as a liquidation line.
 */
export type VenusBasis = 'liquidation' | 'borrow-limit'

/** Whether the Venus read covers every entered market, so its totals can be shown at all. */
export const venusComplete = (r: PositionsResponse): boolean => r.venus.ok && !((r.venus.unreadMarkets ?? 0) > 0)

export function venusBasis(r: PositionsResponse): VenusBasis {
  const l = r.venus.liquidation
  return l && l.agrees && typeof l.debtUsd === 'number' && r.venus.markets.every((m) => typeof m.liquidationThreshold === 'number') ? 'liquidation' : 'borrow-limit'
}

/** Whether the account's own borrowing capacity (effective collateral factors, VAI included) matched getBorrowingPower. */
export const capacityConfirmed = (r: PositionsResponse): boolean => {
  const c = r.venus.borrowCapacity
  return !!c && c.agrees && typeof c.debtUsd === 'number' && r.venus.markets.every((m) => typeof m.effectiveCollateralFactor === 'number')
}

/**
 * The weighted collateral, debt and health a loan is read with: Venus's liquidation line when confirmed; otherwise the
 * account's confirmed borrowing capacity; otherwise the market-wide collateral-factor ratio. Debt includes VAI
 * whenever the comptroller's total was confirmed.
 */
export function venusTotals(r: PositionsResponse): { basis: VenusBasis; weightedUsd: number; debtUsd: number; health: number | null; vaiUsd: number } {
  const basis = venusBasis(r)
  const l = r.venus.liquidation, c = r.venus.borrowCapacity
  if (basis === 'liquidation' && l && typeof l.debtUsd === 'number') return { basis, weightedUsd: l.weightedUsd, debtUsd: l.debtUsd, health: l.health, vaiUsd: Math.max(0, l.debtUsd - r.venus.totalBorrowedUsd) }
  if (capacityConfirmed(r) && c && typeof c.debtUsd === 'number') return { basis, weightedUsd: c.weightedUsd, debtUsd: c.debtUsd, health: c.health, vaiUsd: Math.max(0, c.debtUsd - r.venus.totalBorrowedUsd) }
  return { basis, weightedUsd: r.venus.weightedCollateralUsd, debtUsd: r.venus.totalBorrowedUsd, health: r.venus.healthFactor, vaiUsd: 0 }
}

/** Collateral (weighted per `basis`) and debt, split by whether they move with BNB. */
export interface VenusModel {
  basis: VenusBasis
  cs: number
  cv: number
  bs: number
  bv: number
  suppliedS: number
  suppliedV: number
  borrowedS: number
  borrowedV: number
}

export function venusModel(r: PositionsResponse): VenusModel | null {
  if (!venusComplete(r) || !r.venus.hasPosition) return null
  const { basis, vaiUsd } = venusTotals(r)
  const capacity = basis === 'borrow-limit' && capacityConfirmed(r)
  // VAI is a dollar debt: it stays put when BNB moves.
  const v: VenusModel = { basis, cs: 0, cv: 0, bs: vaiUsd, bv: 0, suppliedS: 0, suppliedV: 0, borrowedS: vaiUsd, borrowedV: 0 }
  for (const m of r.venus.markets) {
    const st = isStable(m.symbol)
    const weight = basis === 'liquidation' ? m.liquidationThreshold ?? 0 : capacity ? m.effectiveCollateralFactor ?? 0 : m.collateralFactor
    const w = m.suppliedUsd * weight
    if (st) { v.cs += w; v.bs += m.borrowedUsd; v.suppliedS += m.suppliedUsd; v.borrowedS += m.borrowedUsd }
    else { v.cv += w; v.bv += m.borrowedUsd; v.suppliedV += m.suppliedUsd; v.borrowedV += m.borrowedUsd }
  }
  return v
}

/** Health at a BNB move of k: weighted collateral over debt, each moving side scaled by k. Null with no debt. */
export function hfAt(v: VenusModel, k: number): number | null {
  const debt = v.bs + v.bv * k
  if (!(debt > 0)) return null
  return (v.cs + v.cv * k) / debt
}

/**
 * The BNB move, as a multiple of today's price, at which health reaches 1.00, or null when no move does.
 * (cs + cv k) / (bs + bv k) = 1  =>  k = (bs - cs) / (cv - bv).
 */
export function liquidationK(v: VenusModel): number | null {
  // A borrow-limit reading says nothing about where Venus liquidates.
  if (v.basis !== 'liquidation') return null
  if (!(v.bs + v.bv > 0)) return null
  const den = v.cv - v.bv
  if (Math.abs(den) < 1e-12) return null
  const k = (v.bs - v.cs) / den
  return Number.isFinite(k) && k > 0 ? k : null
}

/** `liquidated` means Venus could liquidate at that price (a scenario, never an executed liquidation). */
export type LoanState = 'liquidated' | 'under' | 'safe'
export function loanState(hf: number | null, line: number, basis: VenusBasis = 'liquidation'): LoanState {
  if (hf === null) return 'safe'
  if (hf < LIQUIDATION_HF) return basis === 'liquidation' ? 'liquidated' : 'under'
  return hf < line ? 'under' : 'safe'
}

/** Debt to repay, in dollars, to bring health back to `target` (0 when already there). */
export function repayToTarget(weightedCollateralUsd: number, totalBorrowedUsd: number, target = TARGET_HF): number {
  if (!(totalBorrowedUsd > 0)) return 0
  const repay = totalBorrowedUsd - weightedCollateralUsd / target
  return repay > 0 ? Math.min(repay, totalBorrowedUsd) : 0
}

// ---- The whole address ---------------------------------------------------------------------------------------

export interface StressModel {
  /** BNB's dollar price now, the slider's zero. */
  bnbUsd: number
  spotStableUsd: number
  spotVolatileUsd: number
  lps: LpModel[]
  venus: VenusModel | null
  /** Liquidation as a move in percent (negative when BNB must fall), or null. */
  liquidationPct: number | null
  /** True when health is already under 1.00 at today's prices. */
  liquidatedNow: boolean
  /** A second non-stable token in a range, whose moved price the chart's cursor names ("CAKE $1.46"). */
  tag: { symbol: string; usd: number } | null
}

/** BNB's price now: the Venus oracle when the address has a BNB market there, else the spot read, else a BNB pool. */
export function bnbPriceUsd(r: PositionsResponse): number | null {
  const venusBnb = r.venus.markets.find((m) => isBnb(m.symbol) && m.priceUsd > 0)
  if (venusBnb) return venusBnb.priceUsd
  const spot = r.spot.balances.find((b) => isBnb(b.symbol) && (b.priceUsd ?? 0) > 0)
  if (spot?.priceUsd) return spot.priceUsd
  for (const p of r.pancakeV3.positions) {
    if (isBnb(p.token0) && isStable(p.token1) && p.priceCurrent > 0) return p.priceCurrent
    if (isBnb(p.token1) && isStable(p.token0) && p.priceCurrent > 0) return 1 / p.priceCurrent
  }
  return null
}

export function stressModel(r: PositionsResponse): StressModel | null {
  const bnbUsd = bnbPriceUsd(r)
  if (bnbUsd === null) return null
  const prices = knownPrices(r)
  let spotStableUsd = 0, spotVolatileUsd = 0
  for (const b of r.spot.ok ? r.spot.balances : []) {
    if (b.valueUsd === null || !(b.valueUsd > 0)) continue
    if (isStable(b.symbol)) spotStableUsd += b.valueUsd
    else spotVolatileUsd += b.valueUsd
  }
  const lps = r.pancakeV3.ok ? r.pancakeV3.positions.map((p) => lpModel(p, prices)).filter((m): m is LpModel => m !== null) : []
  const venus = venusModel(r)
  const hfNow = venus ? hfAt(venus, 1) : null
  const k = venus ? liquidationK(venus) : null
  const tagLp = lps.find((m) => m.volatile !== null && !isBnb(m.volatile) && m.nowUsd !== null)
  return {
    bnbUsd, spotStableUsd, spotVolatileUsd, lps, venus,
    liquidationPct: k === null ? null : (k - 1) * 100,
    liquidatedNow: venus !== null && venus.basis === 'liquidation' && hfNow !== null && hfNow < LIQUIDATION_HF,
    tag: tagLp && tagLp.volatile && tagLp.nowUsd !== null ? { symbol: priceName(tagLp.volatile), usd: tagLp.nowUsd } : null,
  }
}

/** True when anything on the address moves with BNB; otherwise the stress test has nothing to show. */
export function movesWithBnb(m: StressModel, dustUsd: number): boolean {
  return m.spotVolatileUsd >= dustUsd
    || m.lps.some((l) => !(l.stable0 && l.stable1))
    || (m.venus !== null && (m.venus.suppliedV > 0 || m.venus.borrowedV > 0))
}

export interface Scenario {
  pct: number
  k: number
  bnbUsd: number
  net: number
  hf: number | null
  loan: LoanState
  lps: Array<ReturnType<typeof lpAt>>
  tagUsd: number | null
}

/** Everything at a move of `pct` percent. Net = spot + ranges + Venus supplied - Venus borrowed. Ported from `at`. */
export function at(m: StressModel, pct: number, line: number): Scenario {
  const k = 1 + pct / 100
  const lps = m.lps.map((l) => lpAt(l, k))
  const v = m.venus
  const venusNet = v ? v.suppliedS + v.suppliedV * k - v.borrowedS - v.borrowedV * k : 0
  const net = m.spotStableUsd + m.spotVolatileUsd * k + lps.reduce((t, l) => t + l.valueUsd, 0) + venusNet
  const hf = v ? hfAt(v, k) : null
  return { pct, k, bnbUsd: m.bnbUsd * k, net, hf, loan: loanState(hf, line, v?.basis), lps, tagUsd: m.tag ? m.tag.usd * k : null }
}

/**
 * The "Liquidation" preset: the move at which health reaches 1.00, taken one tenth of a percent past it (as the
 * reference does), so the pill reads "Liquidated" there and health is within 0.01 of 1.00. Null when no move inside
 * the slider's range liquidates the loan.
 */
export function liquidationPreset(m: StressModel): number | null {
  if (m.liquidationPct === null || m.liquidatedNow) return null
  const p = m.liquidationPct
  const past = p < 0 ? -Math.ceil(-p * 10 + 1e-9) / 10 : Math.ceil(p * 10 + 1e-9) / 10
  return past >= MOVE_MIN && past <= MOVE_MAX ? past : null
}

// ---- The chart -----------------------------------------------------------------------------------------------

export const CHART_W = 1000
export const CHART_H = 300

export interface ChartGeometry {
  ymin: number
  ymax: number
  /** Runs of the line, solid while the loan stands, dashed where it is liquidated. */
  runs: Array<{ liquidated: boolean; d: string }>
  /** The area under the standing line. */
  area: string[]
  /** Hatched zone where the loan is liquidated, in chart x. */
  liqZone: { x0: number; x1: number } | null
  bands: Array<{ x0: number; x1: number; label: string }>
}

export const xOfPct = (pct: number): number => ((pct - MOVE_MIN) / (MOVE_MAX - MOVE_MIN)) * CHART_W
export const pctOfX = (f: number): number => {
  const raw = MOVE_MIN + Math.min(1, Math.max(0, f)) * (MOVE_MAX - MOVE_MIN)
  return Math.round(raw / MOVE_STEP) * MOVE_STEP
}
export function yOf(g: Pick<ChartGeometry, 'ymin' | 'ymax'>, net: number): number {
  const span = g.ymax - g.ymin
  return CHART_H * (1 - (net - g.ymin) / (span > 0 ? span : 1))
}

const r1 = (v: number) => Math.round(v * 10) / 10

export function chartGeometry(m: StressModel, line: number): ChartGeometry {
  const pts: Scenario[] = []
  for (let p = MOVE_MIN; p <= MOVE_MAX + 1e-9; p += MOVE_STEP) pts.push(at(m, p, line))
  // Put the exact liquidation point on the line so the solid and dashed runs meet there.
  if (m.liquidationPct !== null && m.liquidationPct > MOVE_MIN && m.liquidationPct < MOVE_MAX) {
    pts.push(at(m, m.liquidationPct, line))
    pts.sort((a, b) => a.pct - b.pct)
  }
  const nets = pts.map((s) => s.net)
  let lo = Math.min(...nets), hi = Math.max(...nets)
  const span = hi - lo
  const pad = span > 0 ? span * 0.12 : Math.max(1, Math.abs(hi) * 0.1)
  lo -= pad; hi += pad
  const g = { ymin: lo, ymax: hi }
  const dead = (s: Scenario) => s.loan === 'liquidated' && s.hf !== null && s.hf < LIQUIDATION_HF - 1e-9
  const runs: ChartGeometry['runs'] = []
  const area: string[] = []
  let cur: { liquidated: boolean; pts: Scenario[] } | null = null
  const flush = () => {
    if (!cur || cur.pts.length === 0) return
    const d = cur.pts.map((s, i) => `${i ? 'L' : 'M'}${r1(xOfPct(s.pct))} ${r1(yOf(g, s.net))}`).join(' ')
    runs.push({ liquidated: cur.liquidated, d })
    if (!cur.liquidated && cur.pts.length > 1) {
      const first = cur.pts[0]!, last = cur.pts[cur.pts.length - 1]!
      area.push(`M${r1(xOfPct(first.pct))} ${CHART_H} L${d.slice(1)} L${r1(xOfPct(last.pct))} ${CHART_H} Z`)
    }
  }
  for (const s of pts) {
    const liq = dead(s)
    if (!cur) cur = { liquidated: liq, pts: [] }
    else if (cur.liquidated !== liq) {
      // Runs meet at the exact liquidation point: it closes the old run and opens the new one.
      const prev: Scenario | undefined = cur.pts[cur.pts.length - 1]
      const exact = s.hf !== null && Math.abs(s.hf - LIQUIDATION_HF) < 1e-6 && m.venus?.basis === 'liquidation'
      if (exact) cur.pts.push(s)
      flush()
      cur = { liquidated: liq, pts: !exact && prev ? [prev] : [] }
    }
    cur.pts.push(s)
  }
  flush()
  let liqZone: ChartGeometry['liqZone'] = null
  if (m.venus && m.venus.basis === 'liquidation') {
    if (m.liquidatedNow && m.liquidationPct === null) liqZone = { x0: 0, x1: CHART_W }
    else if (m.liquidationPct !== null) {
      const x = Math.min(CHART_W, Math.max(0, xOfPct(m.liquidationPct)))
      // Health rises with BNB when the collateral moves more than the debt: liquidated to the left.
      const fallKills = m.venus.cv > m.venus.bv
      liqZone = fallKills ? (x > 0 ? { x0: 0, x1: x } : null) : (x < CHART_W ? { x0: x, x1: CHART_W } : null)
    }
  }
  const bands: ChartGeometry['bands'] = []
  for (const l of m.lps) {
    if (l.volatile === null || l.lowUsd === null || l.highUsd === null || l.nowUsd === null) continue
    const toPct = (usd: number) => (usd / l.nowUsd! - 1) * 100
    const x0 = Math.max(0, xOfPct(toPct(l.lowUsd))), x1 = Math.min(CHART_W, xOfPct(toPct(l.highUsd)))
    if (x1 - x0 < 1) continue
    bands.push({ x0, x1, label: `${l.volatile} range` })
    if (bands.length === 4) break
  }
  return { ymin: g.ymin, ymax: g.ymax, runs, area, liqZone, bands }
}
