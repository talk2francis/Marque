import { termsOf } from '@marque/commerce/terms'
import { avatarSource } from '../../lib/avatar-source'
import type { MarketRow } from './market-model'
import { CATEGORY_LABEL } from './market-model'

/**
 * The Horizon band's three rows (UI pack, Horizon B, 20 Dec 2026): pure, so it is tested without a browser.
 *
 * Preview only: listed agents that run only as a preview, plus agents hireable on BSC testnet only.
 * Hire now: agents with a live, unexpired quote on BSC mainnet; outside builders first, then Marque reference agents.
 * Not hireable now: every other listed agent (no live price, or not answering).
 *
 * The label count is the true size of the group, or null when the list it came from was capped (invariant 19).
 */

export type HorizonState = 'live' | 'test' | 'prev' | 'off'
export type HorizonGroup = 'preview' | 'hire' | 'off'

export interface HorizonAgent {
  id: string
  name: string
  href: string
  category: string | null
  reference: boolean
  imageUrl: string | null
  state: HorizonState
  /** The live price ("0.05 U") for a Hire now tile, the state word otherwise. */
  label: string
  /**
   * The keys one operator's look is recognised by: its owner, a brand read from its name, and its avatar source.
   * Two tiles sharing any key are one family: never side by side, and limited per row and per wall.
   */
  families: string[]
  /** True when the agent has its own picture (registry image or reference portrait), not the generated mark. */
  art: boolean
}

export type HorizonTile =
  | { kind: 'agent'; k: number; c: number; agent: HorizonAgent; delayMs: number; angle: number }
  | { kind: 'cta'; k: number; c: number; delayMs: number; angle: number }

export interface HorizonRow {
  group: HorizonGroup
  label: string
  count: number | null
  tiles: HorizonTile[]
  ampDeg: number
  durS: number
  reverse: boolean
}

/** Geometry of the wall, from the reference (HzB): cylinder radius, degrees between tiles, row offset. */
export const WALL = { radius: 2000, step: 5.2, rowH: 224 } as const

/** Slots per row and where the "List your agent" tiles sit, before any shortening. */
const PLAN: Record<HorizonGroup, { max: number; slots: number; ctas: number[]; ampDeg: number; durS: number; reverse: boolean; label: string }> = {
  // Two "List your agent" tiles in all, none in Hire now (Francis, 21 Dec 2026: four read as too many).
  preview: { max: 14, slots: 15, ctas: [10], ampDeg: 3.12, durS: 84, reverse: false, label: 'Preview only' },
  hire: { max: 19, slots: 19, ctas: [], ampDeg: 4.68, durS: 66, reverse: true, label: 'Hire now' },
  off: { max: 14, slots: 15, ctas: [4], ampDeg: 3.12, durS: 102, reverse: false, label: 'Not hireable now' },
}
/** A row never has fewer slots than this; with fewer agents it keeps its "List your agent" tiles. */
export const MIN_SLOTS = 9

export function agentHref(agentId: string): string {
  const [chain, id] = agentId.includes(':') ? [agentId.split(':')[0], agentId.split(':').pop()] : ['56', agentId]
  return `/agents/${chain === '97' ? '97' : '56'}/${id}`
}

/**
 * The brand a name declares: "Brand <separator> service" (live, 20 Dec 2026: six agents of one operator sat side by
 * side in Hire now) or "Service by Brand" / "Service powered by Brand" (one operator, a different owner per agent).
 */
export function brandOf(name: string): string | null {
  const n = name.trim()
  const sep = /^(.{2,40}?)(?:\s+(?:\u2014|\u2013|\u00b7|-|\|)|:)\s+\S/.exec(n)
  if (sep) return sep[1]!.toLowerCase()
  const by = /\s(?:powered\s+)?by\s+([A-Za-z0-9][\w.-]{1,30})$/i.exec(n)
  return by ? by[1]!.toLowerCase() : null
}

/** Words too common to mark a brand when two names start with them. */
const COMMON_FIRST = new Set(['the', 'a', 'an', 'my', 'ai', 'agent', 'bnb', 'bsc', 'defi', 'smart', 'auto', 'test', 'venus', 'pancakeswap', 'yield', 'grid'])

/** A name's first word, when it could be a brand ("BORT Swap Core #10934", "Mandate Range-1"). */
export function firstWordOf(name: string): string | null {
  const m = /^([A-Za-z][A-Za-z0-9]{2,})(?=[\s:\u2014\u2013-])/.exec(name.trim())
  const w = m ? m[1]!.toLowerCase() : null
  return w && !COMMON_FIRST.has(w) ? w : null
}

/**
 * Every family key of an agent. `shared` holds first words that start two or more listed names. A Marque reference
 * agent is not keyed by owner: each has its own designed portrait and they are labelled as first party.
 */
export function familiesOf(a: { name: string; owner?: string | null; reference: boolean; src: string }, shared: ReadonlySet<string>): string[] {
  const brand = brandOf(a.name)
  const word = firstWordOf(a.name)
  const keys = [
    a.src,
    a.owner && !a.reference ? `owner:${a.owner.toLowerCase()}` : null,
    brand ? `brand:${brand}` : null,
    word && shared.has(word) ? `brand:${word}` : null,
  ]
  return [...new Set(keys.filter((k): k is string => k !== null))]
}

const overlaps = (a: readonly string[], b: readonly string[]) => a.some((k) => b.includes(k))

export interface WallOptions {
  /** First words that start two or more listed names (see familiesOf). */
  shared?: ReadonlySet<string>
  /** True for an avatar source known to have no servable picture (the image proxy's recent misses). */
  noArt?: (src: string) => boolean
}

/** Which group and tile a listed agent belongs to, at `now`. Pulled agents never reach this list (failed: 'group'). */
export function horizonAgent(r: MarketRow, now = Date.now(), opts: WallOptions = {}): { group: HorizonGroup; agent: HorizonAgent } {
  const terms = termsOf(r.commerce, now)
  const nets = r.networks ?? (r.commerce.chainId === 97 ? [97] : [56])
  let state: HorizonState
  let label: string
  if (terms.state === 'fresh' && terms.chainId === 56 && terms.priceLabel) { state = 'live'; label = terms.priceLabel }
  else if (terms.state === 'fresh' && terms.chainId === 97 && !nets.includes(56)) { state = 'test'; label = 'Testnet' }
  else if (r.commerce.state === 'preview_only' || (r.previewable && r.liveness !== 'down')) { state = 'prev'; label = 'Preview only' }
  else { state = 'off'; label = 'No live price' }
  const src = avatarSource({ id: r.agentId, reference: r.isReference, imageUrl: r.identity.imageUrl, size: 132 })
  const agent: HorizonAgent = {
    id: r.agentId, name: r.name, href: agentHref(r.agentId), category: r.category, reference: r.isReference,
    imageUrl: r.identity.imageUrl, state, label,
    families: familiesOf({ name: r.name, owner: r.owner, reference: r.isReference, src: src.src ?? `none:${r.agentId}` }, opts.shared ?? new Set()),
    // A declared picture the image proxy could not serve falls back to the platform mark in the browser.
    art: src.kind !== 'fallback' && !(src.kind === 'registry' && opts.noArt?.(src.src) === true),
  }
  return { group: state === 'live' ? 'hire' : state === 'off' ? 'off' : 'preview', agent }
}

/** "Name, category, price or state" for the tile's link. */
export function tileName(a: HorizonAgent): string {
  const cat = a.category ? CATEGORY_LABEL[a.category] ?? null : null
  const what = a.state === 'live' ? a.label : a.state === 'test' ? 'testnet only' : a.label.toLowerCase()
  return [a.name, cat ? cat.toLowerCase() : null, what].filter(Boolean).join(', ')
}

/**
 * Fill slots nearest the centre first with the strongest agents (the list arrives in the marketplace's own order),
 * skipping a candidate whose avatar matches a placed neighbour within about two slots, across or between rows.
 * Ported from arrange() in the reference.
 */
export function arrange<T extends { families: readonly string[] }>(
  slots: Array<{ x: number; y: number; skip: boolean }>, list: readonly T[], placed: Array<{ x: number; y: number; f: readonly string[] }> = [],
): Array<T | null> {
  const pool = list.slice()
  const out: Array<T | null> = slots.map(() => null)
  const order = slots.map((s, i) => ({ s, i })).sort((a, b) => Math.abs(a.s.x) - Math.abs(b.s.x) || a.i - b.i)
  for (const { s, i } of order) {
    if (s.skip || !pool.length) continue
    const near = placed.filter((p) => (p.x - s.x) ** 2 + (p.y - s.y) ** 2 <= 4.1).map((p) => p.f)
    let pick = pool.findIndex((a) => !near.some((f) => overlaps(f, a.families)))
    if (pick < 0) pick = 0
    const a = pool.splice(pick, 1)[0]!
    out[i] = a
    placed.push({ x: s.x, y: s.y, f: a.families })
  }
  return out
}

/** How many slots a row gets, and where its "List your agent" tiles go, so that no slot is ever blank. */
export function rowPlan(group: HorizonGroup, agents: number): { slots: number; ctas: number[] } {
  const p = PLAN[group]
  const full = p.slots
  const shown = Math.min(agents, p.max)
  const slots = Math.max(MIN_SLOTS, Math.min(full, shown + p.ctas.length))
  if (slots === full) return { slots, ctas: p.ctas }
  // Shortened: keep the same count of "List your agent" tiles, placed at the same relative positions.
  const ctas = p.ctas.map((k) => Math.round((k / (full - 1)) * (slots - 1)))
  const unique = [...new Set(ctas)]
  while (unique.length < p.ctas.length) unique.push([...Array(slots).keys()].reverse().find((k) => !unique.includes(k))!)
  // With fewer agents than the remaining slots, the spare slots also become "List your agent" tiles.
  const spare = slots - unique.length - shown
  for (let i = 0; i < spare; i++) {
    const free = [...Array(slots).keys()].filter((k) => !unique.includes(k)).sort((a, b) => Math.abs(b - (slots - 1) / 2) - Math.abs(a - (slots - 1) / 2))
    if (free[0] !== undefined) unique.push(free[0])
  }
  return { slots, ctas: unique.sort((a, b) => a - b) }
}

/**
 * At most this many tiles of one family per row, and on the whole wall (one operator's look never dominates; Francis,
 * 21 Dec 2026: no repeated brand in a row).
 */
export const FAMILY_PER_ROW = 1
export const FAMILY_PER_WALL = 2

/** A small seeded generator (mulberry32), so a given hour always draws the same wall on server and tests. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = Math.imul(a ^ (a >>> 15), 1 | a)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}
function shuffled<T>(list: readonly T[], rnd: () => number): T[] {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/**
 * Which agents a row shows: agents with their own picture (the generated mark only tops a row up to MIN_SLOTS, so a
 * row with few pictured agents is shorter rather than filled with marks), at most FAMILY_PER_ROW of a family per row and FAMILY_PER_WALL on the wall, drawn in a
 * different order each hour. Outside builders still come before Marque reference agents in Hire now.
 */
export function pickRow(list: readonly HorizonAgent[], max: number, used: Map<string, number>, rnd: () => number, group: HorizonGroup): HorizonAgent[] {
  const tiers = group === 'hire' ? [list.filter((a) => !a.reference), list.filter((a) => a.reference)] : [list.slice()]
  const ordered = tiers.flatMap((tier) => [...shuffled(tier.filter((a) => a.art), rnd), ...shuffled(tier.filter((a) => !a.art), rnd)])
  // Pictures first across tiers too: a reference portrait beats an outside agent with no picture.
  const byArt = [...ordered.filter((a) => a.art), ...ordered.filter((a) => !a.art)]
  const out: HorizonAgent[] = []
  const inRow = new Map<string, number>()
  // The generated mark only tops up a row that would otherwise fall below the shortest row (Francis, 21 Dec 2026).
  const floor = Math.max(0, MIN_SLOTS - PLAN[group].ctas.length)
  for (const a of byArt) {
    if (out.length === max) break
    if (!a.art && out.length >= floor) break
    if (a.families.some((f) => (inRow.get(f) ?? 0) >= FAMILY_PER_ROW || (used.get(f) ?? 0) >= FAMILY_PER_WALL)) continue
    out.push(a)
    for (const f of a.families) {
      inRow.set(f, (inRow.get(f) ?? 0) + 1)
      used.set(f, (used.get(f) ?? 0) + 1)
    }
  }
  return out
}

/**
 * The three rows from the marketplace's listed agents, in its own ranking order.
 * `complete` is false when the list was capped: the labels then carry no count rather than a page size.
 */
export function horizonRows(rows: readonly MarketRow[], complete: boolean, now = Date.now(), opts: Pick<WallOptions, 'noArt'> = {}): HorizonRow[] {
  const groups: Record<HorizonGroup, HorizonAgent[]> = { preview: [], hire: [], off: [] }
  const seen = new Set<string>()
  const unique = rows.filter((r) => !seen.has(r.agentId) && seen.add(r.agentId) !== undefined)
  const starts = new Map<string, number>()
  for (const r of unique) {
    const w = firstWordOf(r.name)
    if (w) starts.set(w, (starts.get(w) ?? 0) + 1)
  }
  // A first word is a brand when it starts two names, or when another name declares it ("Gridloom by Pokter").
  const declared = unique.map((r) => brandOf(r.name)).filter((b): b is string => b !== null && !/\s/.test(b))
  const shared = new Set([...[...starts].filter(([, n]) => n >= 2).map(([w]) => w), ...declared])
  for (const r of unique) {
    const { group, agent } = horizonAgent(r, now, { ...opts, shared })
    groups[group].push(agent)
  }
  const order: HorizonGroup[] = ['preview', 'hire', 'off']
  const placed: Array<{ x: number; y: number; f: readonly string[] }> = []
  const used = new Map<string, number>()
  const rnd = seeded(Math.floor(now / 3_600_000))
  // Hire now picks first, so the wall's family budget goes to the agents a visitor can hire.
  const picked: Record<HorizonGroup, HorizonAgent[]> = { preview: [], hire: [], off: [] }
  for (const g of ['hire', 'preview', 'off'] as const) picked[g] = pickRow(groups[g], PLAN[g].max, used, rnd, g)
  return order.map((group, ri) => {
    const plan = PLAN[group]
    const list = groups[group]
    const shown = picked[group]
    const { slots, ctas } = rowPlan(group, shown.length)
    const half = (slots - 1) / 2
    const slotPos = Array.from({ length: slots }, (_, k) => ({ x: k - half, y: ri, skip: ctas.includes(k) }))
    const picks = arrange(slotPos, shown, placed)
    const tiles: HorizonTile[] = []
    for (let k = 0; k < slots; k++) {
      const c = k - half
      const delayMs = Math.round(150 + Math.abs(c) * 110 + Math.abs(ri - 1) * 160)
      const angle = Number((c * WALL.step).toFixed(2))
      const a = picks[k]
      if (ctas.includes(k)) tiles.push({ kind: 'cta', k, c, delayMs, angle })
      else if (a) tiles.push({ kind: 'agent', k, c, agent: a, delayMs, angle })
      else tiles.push({ kind: 'cta', k, c, delayMs, angle }) // never a blank slot
    }
    return { group, label: plan.label, count: complete ? list.length : null, tiles, ampDeg: plan.ampDeg, durS: plan.durS, reverse: plan.reverse }
  })
}
