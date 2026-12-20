import type { Brief } from '../../lib/brief'
import { amount, countWord, pct, plural, price, priceShort, ratio, usd, usdAbout } from './format'
import {
  LIQUIDATION_HF, TARGET_HF, isStable, lpAmounts, lpModel, knownPrices, liquidationK, priceName, repayToTarget,
  stressModel, venusModel, type LpModel, type StressModel,
} from './stress'
import type { Approvals, PositionsResponse, SpotBalance } from './types'

/**
 * The Readout (UI pack 4.2, 4.4 and 4.7): the API's read turned into a verdict, a summary, three groups of rows and
 * up to four next steps. Pure, so every case is tested with a fixture. No figure here is made up: a row, a clause or
 * a step whose number cannot be worked out from the read is left out.
 */

export type Group = 'need' | 'idle' | 'fine'
export type Tone = 'risk' | 'warn' | 'ok' | 'steel' | 'quiet'
/** The agent category that does a row's next step (the marketplace's category keys). */
export type AgentCategory = 'health_factor' | 'security' | 'yield' | 'rebalancing' | 'grid'

export interface LoanFacts {
  hf: number
  line: number
  collateralUsd: number
  collateralWords: string | null
  borrowedUsd: number
  borrowedWords: string | null
  /** Liquidation as a BNB price and a move from today's, when a move liquidates it. */
  liquidation: { priceUsd: number; movePct: number; source: 'reader' | 'model' } | null
  bnbUsd: number | null
  /** Repay to reach the target, in the largest borrowed token. */
  repay: { amount: number; symbol: string; usd: number } | null
}

export interface IdleFacts {
  usd: number
  symbol: string
  /** Net APR at this size and where, and what a year of it earns. Null when no rate was read. */
  best: { venue: string; netAprPct: number; yearUsd: number; costUsd: number; paybackDays: number | null } | null
  worthMoving: boolean
  /** The largest stablecoin balance, which a yield brief asks about. */
  asset: { symbol: string; amount: number }
}

export interface RangeFacts {
  model: LpModel
  holds: string
  feesUsd: number
  feeTierPct: number
  /** The range and the price now, as words: dollars when one side is a stablecoin, the pool's unit otherwise. */
  low: string
  high: string
  now: string
  priceWord: string
  side: 'in' | 'below' | 'above'
}

export interface SpotFacts { symbol: string; amount: number; usd: number; stable: boolean }

export type Row =
  | { id: string; kind: 'loan'; group: Group; name: string; sentence: string; value: string; valueUsd: null; pill: { text: string; tone: Tone }; category: 'health_factor'; loan: LoanFacts }
  | { id: string; kind: 'idle'; group: Group; name: string; sentence: string; value: string; valueUsd: number; pill: { text: string; tone: Tone }; category: 'yield'; idle: IdleFacts }
  | { id: string; kind: 'range'; group: Group; name: string; sentence: string; value: string; valueUsd: number; pill: { text: string; tone: Tone }; category: 'rebalancing'; range: RangeFacts }
  | { id: string; kind: 'spot'; group: Group; name: string; sentence: string; value: string; valueUsd: number; pill: { text: string; tone: Tone }; category: 'grid'; spot: SpotFacts }
  | { id: string; kind: 'approvals'; group: Group; name: string; sentence: string; value: string; valueUsd: null; pill: { text: string; tone: Tone }; category: 'security'; token: string; risky: number }

export interface Step {
  rowId: string
  category: AgentCategory
  /** The sentence in parts; `b` parts are set in the ink colour. */
  parts: Array<{ t: string; b?: boolean }>
  brief: Brief
}

export interface Segment { t: string; tone?: 'b' | 'risk' }

export interface Readout {
  empty: boolean
  grossUsd: number
  debtUsd: number
  netUsd: number
  verdict: Segment[]
  /** Readers that did not answer, in plain words, so a total is never read as complete when it is not. */
  missing: string[]
  summary: { netUsd: number; needs: number; idleUsd: number; idleCount: number; hidden: number }
  groups: Array<{ group: Group; rows: Row[]; totalUsd: number }>
  steps: Step[]
  dust: SpotBalance[]
  unpriced: SpotBalance[]
  stress: StressModel | null
}

const GROUP_ORDER: Group[] = ['need', 'idle', 'fine']
const bnbMarket = (symbol: string) => priceName(symbol).toUpperCase() === 'BNB'

/** "4.20 BNB and 1,200 USDT", from per-market dollar figures and prices. */
function tokenWords(items: Array<{ symbol: string; usd: number; priceUsd: number }>): string | null {
  const parts = items.filter((i) => i.usd > 0 && i.priceUsd > 0).sort((a, b) => b.usd - a.usd).map((i) => `${amount(i.usd / i.priceUsd)} ${i.symbol}`)
  if (!parts.length) return null
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** The loan's liquidation: the chain reader's own BNB figure when it applies to this model, else the model's. */
export function loanLiquidation(r: PositionsResponse, bnbUsd: number | null): LoanFacts['liquidation'] {
  const v = venusModel(r)
  if (!v) return null
  const k = liquidationK(v)
  // The reader moves one market and holds the rest; that is the same model only when BNB is the one market that moves.
  const volatileMarkets = r.venus.markets.filter((m) => !isStable(m.symbol) && (m.suppliedUsd > 0 || m.borrowedUsd > 0))
  const bnb = volatileMarkets.length === 1 && bnbMarket(volatileMarkets[0]!.symbol) ? volatileMarkets[0]! : null
  if (bnb && bnb.borrowedUsd === 0 && bnb.liquidationPriceUsd !== null && bnb.pctDropToLiquidation !== null) {
    return { priceUsd: bnb.liquidationPriceUsd, movePct: -bnb.pctDropToLiquidation, source: 'reader' }
  }
  if (k === null || bnbUsd === null) return null
  return { priceUsd: bnbUsd * k, movePct: (k - 1) * 100, source: 'model' }
}

function loanRow(r: PositionsResponse, bnbUsd: number | null, line: number): Row | null {
  const hf = r.venus.healthFactor
  if (!r.venus.ok || !r.venus.hasPosition || hf === null) return null
  const supplied = r.venus.markets.map((m) => ({ symbol: m.symbol, usd: m.suppliedUsd, priceUsd: m.priceUsd }))
  const borrowed = r.venus.markets.map((m) => ({ symbol: m.symbol, usd: m.borrowedUsd, priceUsd: m.priceUsd }))
  const liquidation = loanLiquidation(r, bnbUsd)
  const repayUsd = repayToTarget(r.venus.weightedCollateralUsd, r.venus.totalBorrowedUsd, TARGET_HF)
  const biggest = [...r.venus.markets].filter((m) => m.borrowedUsd > 0 && m.priceUsd > 0).sort((a, b) => b.borrowedUsd - a.borrowedUsd)[0]
  const repay = repayUsd > 0 && biggest ? { amount: repayUsd / biggest.priceUsd, symbol: biggest.symbol, usd: repayUsd } : null
  const under = hf < line
  const sentence = liquidation === null
    ? 'No move in BNB brings its health down to 1.00.'
    : `Liquidated if BNB ${liquidation.movePct < 0 ? 'falls' : 'rises'} ${pct(liquidation.movePct)}, to ${price(liquidation.priceUsd)}.`
  return {
    id: 'loan', kind: 'loan', group: under ? 'need' : 'fine', name: 'Venus loan',
    sentence: hf < LIQUIDATION_HF ? 'Health is under 1.00 now, so Venus can liquidate it.' : sentence,
    value: `Health ${hf.toFixed(2)}`, valueUsd: null,
    pill: under ? { text: 'Under your line', tone: 'risk' } : { text: 'Safe', tone: 'ok' },
    category: 'health_factor',
    loan: {
      hf, line, collateralUsd: supplied.reduce((t, s) => t + s.usd, 0), collateralWords: tokenWords(supplied),
      borrowedUsd: r.venus.totalBorrowedUsd, borrowedWords: tokenWords(borrowed), liquidation, bnbUsd, repay,
    },
  }
}

/** The stablecoins sitting in the wallet (the API's idleStableUsd counts USDT and USDC). */
function idleRow(r: PositionsResponse, dustUsd: number): Row | null {
  const idleUsd = r.spot.idleStableUsd
  if (!r.spot.ok || !(idleUsd >= dustUsd)) return null
  const stables = r.spot.balances.filter((b) => isStable(b.symbol) && (b.valueUsd ?? 0) >= dustUsd)
  // Stablecoins that are each under the dust floor are listed as small balances, never also as idle capital.
  if (!stables.length) return null
  const symbol = stables.length === 1 ? stables[0]!.symbol : 'stablecoins'
  const largest = [...stables].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))[0]!
  const asset = { symbol: largest.symbol, amount: largest.amount }
  const by = r.bestYield
  let best: IdleFacts['best'] = null
  if (by && Number.isFinite(by.netAprPct) && Number.isFinite(by.grossAprPct)) {
    // The API sizes the quote at the idle amount; its one-off cost is the gap between gross and net over a year.
    const costUsd = Math.max(0, ((by.grossAprPct - by.netAprPct) / 100) * idleUsd)
    const grossYear = (by.grossAprPct / 100) * idleUsd
    best = {
      venue: by.protocol.charAt(0).toUpperCase() + by.protocol.slice(1),
      netAprPct: by.netAprPct,
      yearUsd: Math.max(0, (by.netAprPct / 100) * idleUsd),
      costUsd,
      paybackDays: grossYear > 0 ? Math.ceil((costUsd / grossYear) * 365) : null,
    }
  }
  // D8: earning nothing only above break-even (a null break-even means a move never pays for itself).
  const worthMoving = best !== null && by !== null && by.breakEvenUsd !== null && idleUsd > by.breakEvenUsd && best.yearUsd > 0
  const name = `Idle ${symbol}`
  if (worthMoving && best) {
    return {
      id: 'idle', kind: 'idle', group: 'idle', name, value: usd(idleUsd), valueUsd: idleUsd,
      sentence: `In the wallet, not invested. Could earn about ${usdAbout(best.yearUsd)} a year.`,
      pill: { text: 'Not earning', tone: 'warn' }, category: 'yield', idle: { usd: idleUsd, symbol, best, worthMoving, asset },
    }
  }
  return {
    id: 'idle', kind: 'idle', group: 'fine', name, value: usd(idleUsd), valueUsd: idleUsd,
    sentence: best ? 'In the wallet. At this size, moving it costs more than a year of yield.' : 'In the wallet, not invested. No yield rate could be read just now.',
    pill: { text: best ? 'Too small to move' : 'Held', tone: 'quiet' }, category: 'yield', idle: { usd: idleUsd, symbol, best, worthMoving: false, asset },
  }
}

function rangeRow(m: LpModel): Row {
  const now = lpAmountsNow(m)
  const valueUsd = now.x * m.u0 + now.y * m.u1
  const holds = [now.x > 0 ? `${amount(now.x)} ${m.token0}` : null, now.y > 0 ? `${amount(now.y)} ${m.token1}` : null].filter(Boolean).join(' and ') || 'Nothing'
  const dollar = m.volatile !== null && m.lowUsd !== null && m.highUsd !== null && m.nowUsd !== null
  const low = dollar ? priceShort(m.lowUsd!) : ratio(m.a)
  const high = dollar ? priceShort(m.highUsd!) : ratio(m.b)
  const nowW = dollar ? price(m.nowUsd!) : ratio(m.p0)
  const priceWord = dollar ? priceName(m.volatile!) : `the ${m.token0} price in ${m.token1}`
  let side: RangeFacts['side'] = 'in'
  if (!m.inRangeNow) {
    if (dollar) side = m.nowUsd! <= m.lowUsd! ? 'below' : 'above'
    else side = m.p0 <= m.a ? 'below' : 'above'
  }
  const name = m.volatile !== null && m.stable !== null ? `${m.volatile} / ${m.stable} range` : `${m.token0} / ${m.token1} range`
  let sentence: string
  if (side === 'in') sentence = `Earning fees while ${priceWord} stays between ${low} and ${high}.`
  else if (dollar) {
    const only = side === 'below' ? m.volatile! : m.stable!
    sentence = `${priceName(m.volatile!)} ${side === 'below' ? 'fell under' : 'rose above'} the range, so it holds only ${only} and earns no fees.`
  } else {
    const only = now.x > 0 ? m.token0 : m.token1
    sentence = `The price left the range, so it holds only ${only} and earns no fees.`
  }
  return {
    id: `range-${m.tokenId}`, kind: 'range', group: side === 'in' ? 'fine' : 'idle', name, sentence,
    value: usd(valueUsd), valueUsd,
    pill: side === 'in' ? { text: 'In range', tone: 'ok' } : { text: 'Out of range', tone: 'warn' },
    category: 'rebalancing',
    range: { model: m, holds, feesUsd: m.feesUsd, feeTierPct: m.fee / 10_000, low, high, now: nowW, priceWord, side },
  }
}

const lpAmountsNow = (m: LpModel) => lpAmounts(m.L, m.a, m.b, m.p0)

function spotRows(r: PositionsResponse, dustUsd: number): Row[] {
  if (!r.spot.ok) return []
  return r.spot.balances
    .filter((b) => !isStable(b.symbol) && b.valueUsd !== null && b.valueUsd >= dustUsd)
    .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
    .map((b) => ({
      id: `spot-${b.symbol}`, kind: 'spot' as const, group: 'fine' as const, name: `Spot ${b.symbol}`,
      sentence: `${amount(b.amount)} ${b.symbol} in the wallet. A grid could trade it inside a band you set.`,
      value: usd(b.valueUsd!), valueUsd: b.valueUsd!, pill: { text: 'Grid candidate', tone: 'steel' as const }, category: 'grid' as const,
      spot: { symbol: b.symbol, amount: b.amount, usd: b.valueUsd!, stable: false },
    }))
}

/** Approvals rows, once a reader exists (4.6). Today the input is always null and this returns nothing. */
function approvalRows(approvals: Approvals): Row[] {
  if (!approvals) return []
  const risky = approvals.filter((a) => !a.verified && !a.linkedToPosition)
  if (!risky.length) return []
  const token = risky[0]!.token
  return [{
    id: 'approvals', kind: 'approvals', group: 'need', name: 'Token approvals',
    sentence: `An unverified contract can spend ${risky[0]!.unlimited ? 'all of' : 'some of'} this wallet's ${token}.`,
    value: risky[0]!.unlimited ? 'Unlimited' : amount(risky[0]!.amount ?? 0), valueUsd: null,
    pill: { text: `${risky.length} risky`, tone: 'risk' }, category: 'security', token, risky: risky.length,
  }]
}

function clause(row: Row): Segment[] | null {
  if (row.kind === 'loan') {
    const l = row.loan.liquidation
    if (row.loan.hf < LIQUIDATION_HF) return [{ t: 'the Venus loan is under health 1.00 now' }]
    if (!l) return [{ t: 'the Venus loan is under your line of ' }, { t: row.loan.line.toFixed(2), tone: 'b' }]
    return [{ t: `the Venus loan is liquidated if BNB ${l.movePct < 0 ? 'falls' : 'rises'} ` }, { t: pct(l.movePct), tone: 'risk' }]
  }
  if (row.kind === 'approvals') return [{ t: `an unverified contract can spend all of its ${row.token}` }]
  return null
}

function verdictOf(grossUsd: number, debtUsd: number, needs: Row[], empty: boolean): Segment[] {
  if (empty) return [{ t: 'Nothing to read here yet: no tracked balance, Venus position or PancakeSwap range on this address.' }]
  const out: Segment[] = debtUsd > 0
    ? [{ t: 'Holds ' }, { t: usd(grossUsd), tone: 'b' }, { t: ' and owes ' }, { t: usd(debtUsd), tone: 'b' }, { t: '. ' }]
    : [{ t: 'Holds ' }, { t: usd(grossUsd), tone: 'b' }, { t: '. Nothing is borrowed. ' }]
  const clauses = needs.map(clause).filter((c): c is Segment[] => c !== null).slice(0, 2)
  if (needs.length === 0 || clauses.length === 0) { out.push({ t: 'Nothing needs you now.' }); return out }
  if (needs.length === 1) out.push({ t: 'One thing needs you now: ' }, ...clauses[0]!, { t: '.' })
  else out.push({ t: `${countWord(needs.length)} things need you now: ` }, ...clauses[0]!, ...(clauses[1] ? [{ t: ', and ' }, ...clauses[1]] : []), { t: '.' })
  return out
}

export const verdictText = (v: Segment[]): string => v.map((s) => s.t).join('').trim()

/** Risk order inside "Needs you now": a loan under its line first. */
const RISK: Record<Row['kind'], number> = { loan: 0, approvals: 1, idle: 2, range: 3, spot: 4 }

/** `line` is LOAN_LINE and `dustUsd` DUST_USD from @marque/positions, passed in by the page. */
export function readout(r: PositionsResponse, opts: { line: number; dustUsd: number; approvals?: Approvals }): Readout {
  const { line, dustUsd } = opts
  const stress = stressModel(r)
  const bnbUsd = stress?.bnbUsd ?? null
  const prices = knownPrices(r)
  const ranges = r.pancakeV3.ok ? r.pancakeV3.positions.map((p) => lpModel(p, prices)).filter((m): m is LpModel => m !== null) : []
  const loan = loanRow(r, bnbUsd, line)
  const idle = idleRow(r, dustUsd)
  const rows: Row[] = [
    ...(loan ? [loan] : []),
    ...approvalRows(opts.approvals ?? null),
    ...(idle ? [idle] : []),
    ...ranges.map(rangeRow).sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0)),
    ...spotRows(r, dustUsd),
  ]
  const groups = GROUP_ORDER.map((group) => {
    const list = rows.filter((x) => x.group === group).sort((a, b) => RISK[a.kind] - RISK[b.kind])
    return { group, rows: list, totalUsd: list.reduce((t, x) => t + (x.valueUsd ?? 0), 0) }
  }).filter((g) => g.rows.length > 0)

  const balances = r.spot.ok ? r.spot.balances : []
  const dust = balances.filter((b) => b.valueUsd !== null && b.valueUsd < dustUsd && b.amount > 0)
  const unpriced = balances.filter((b) => b.valueUsd === null && b.amount > 0)
  const spotUsd = balances.reduce((t, b) => t + (b.valueUsd ?? 0), 0)
  const rangesUsd = rows.reduce((t, x) => t + (x.kind === 'range' ? x.valueUsd : 0), 0)
  const venusSupplied = r.venus.ok ? r.venus.markets.reduce((t, m) => t + m.suppliedUsd, 0) : 0
  const debtUsd = r.venus.ok ? r.venus.totalBorrowedUsd : 0
  const grossUsd = spotUsd + rangesUsd + venusSupplied
  const missing = [
    !r.spot.ok ? 'wallet balances' : null,
    !r.venus.ok ? 'Venus' : null,
    !r.pancakeV3.ok ? 'PancakeSwap ranges' : null,
  ].filter((x): x is string => x !== null)
  const empty = missing.length === 0 && rows.length === 0 && dust.length === 0 && unpriced.length === 0 && grossUsd === 0 && debtUsd === 0
  const needs = rows.filter((x) => x.group === 'need').sort((a, b) => RISK[a.kind] - RISK[b.kind])
  const idleGroup = groups.find((g) => g.group === 'idle')

  return {
    empty, grossUsd, debtUsd, netUsd: grossUsd - debtUsd,
    verdict: verdictOf(grossUsd, debtUsd, needs, empty),
    missing,
    summary: { netUsd: grossUsd - debtUsd, needs: needs.length, idleUsd: idleGroup?.totalUsd ?? 0, idleCount: idleGroup?.rows.length ?? 0, hidden: dust.length },
    groups,
    steps: stepsOf(r, [...needs, ...(idleGroup?.rows ?? [])]),
    dust, unpriced, stress,
  }
}

/** "Do these, in order" (4.7): up to four steps, "Needs you now" first, then "Earning nothing". */
function stepsOf(r: PositionsResponse, rows: Row[]): Step[] {
  const out: Step[] = []
  for (const row of rows) {
    if (out.length === 4) break
    if (row.kind === 'loan') {
      const rp = row.loan.repay
      if (!rp) continue
      out.push({
        rowId: row.id, category: 'health_factor',
        parts: [{ t: 'Repay ' }, { t: `${amount(rp.amount)} ${rp.symbol}`, b: true }, { t: ` so the loan is back at ${TARGET_HF.toFixed(2)}.` }],
        brief: { category: 'health_factor', address: r.address, targetHf: TARGET_HF },
      })
    } else if (row.kind === 'approvals') {
      out.push({
        rowId: row.id, category: 'security',
        parts: [{ t: "Revoke the unverified contract's " }, { t: `${row.token} approval`, b: true }, { t: '.' }],
        brief: { category: 'security', token: row.token },
      })
    } else if (row.kind === 'idle' && row.idle.best) {
      out.push({
        rowId: row.id, category: 'yield',
        parts: [{ t: 'Put the idle ' }, { t: usd(row.idle.usd), b: true }, { t: ` to work, about ${usdAbout(row.idle.best.yearUsd)} a year.` }],
        brief: idleBrief(row.idle),
      })
    } else if (row.kind === 'range') {
      const what = row.range.model.volatile !== null ? `${priceName(row.range.model.volatile)} range` : `${row.range.model.token0} / ${row.range.model.token1} range`
      out.push({
        rowId: row.id, category: 'rebalancing',
        parts: [{ t: 'Re-centre the ' }, { t: what, b: true }, { t: ' so it earns again.' }],
        brief: { category: 'rebalancing', positionId: row.range.model.tokenId, address: r.address },
      })
    }
  }
  return out
}

/** A yield brief for the idle row's Hire: its largest stablecoin balance. */
export function idleBrief(i: IdleFacts): Brief {
  return { category: 'yield', asset: i.asset.symbol, amount: i.asset.amount }
}

/** A grid brief for a spot row's Hire (the grid form takes BNB, not WBNB). */
export function gridBrief(s: SpotFacts): Brief {
  return { category: 'grid', pair: priceName(s.symbol), capitalUsd: s.usd }
}

export const GROUP_WORDS: Record<Group, { title: string; tone: Tone }> = {
  need: { title: 'Needs you now', tone: 'risk' },
  idle: { title: 'Earning nothing', tone: 'warn' },
  fine: { title: 'Fine for now', tone: 'ok' },
}

export function groupNote(g: { group: Group; totalUsd: number }): string {
  if (g.group === 'need') return 'Act on these first'
  if (g.group === 'idle') return `${usd(g.totalUsd)} sitting still`
  return 'Nothing to do today'
}

export const hiddenWords = (n: number): string => plural(n, 'balance', 'balances')
