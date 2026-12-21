import { termsOf } from '@marque/commerce/terms'
import { avatarSource } from '../../lib/avatar-source'
import type { MarketRow } from './market-model'
import { CATEGORY_LABEL } from './market-model'

/**
 * The Horizon band's three rows (UI pack, Horizon B; one showroom since 21 Dec 2026): pure, so it is tested without a
 * browser.
 *
 * Francis, 21 Dec 2026: the rows are no longer split by hiring status and carry no row label. All three rows are drawn
 * from one pool: every listed agent whose own picture is verified (a reference portrait, or a registered picture the
 * image proxy has checked and stored), whatever its hiring state. Each tile keeps its own name, price or state and
 * destination. Agents hireable at a live mainnet price sit nearest the centre of each row; different operators come
 * before a second agent of an operator already shown, and one artwork appears once on the wall.
 * The marketplace list, its filters, eligibility rules and counts below the band are not affected.
 */

export type HorizonState = 'live' | 'test' | 'prev' | 'off'
/** The three rows, top to bottom. */
export type HorizonRowKey = 'top' | 'middle' | 'bottom'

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
   * The keys one operator is recognised by: its owner and a brand read from its name. Two tiles sharing any key are one
   * family: never side by side, one per family across the wall first, and a few more only to fill a row.
   */
  families: string[]
  /**
   * True when the agent's own picture is known to be servable: a reference portrait, or a registered picture the image
   * proxy has checked and stored (the shared portrait record). Only these are ever drawn on the wall.
   */
  art: boolean
  /** The picture the tile shows (same origin), and its srcset for a reference portrait. */
  imageSrc: string | null
  imageSrcSet?: string
  /** One key per distinct artwork: the same picture under another URL or agent has the same key. Unique on the wall. */
  artKey: string | null
}

export type HorizonTile =
  /** `reserves`: pictured agents from the same row, used in turn if this tile's picture fails to load in the browser. */
  | { kind: 'agent'; k: number; c: number; agent: HorizonAgent; reserves: HorizonAgent[]; delayMs: number; angle: number }
  | { kind: 'cta'; k: number; c: number; delayMs: number; angle: number }

export interface HorizonRow {
  key: HorizonRowKey
  tiles: HorizonTile[]
  ampDeg: number
  durS: number
  reverse: boolean
}

/** Geometry of the wall, from the reference (HzB): cylinder radius, degrees between tiles, row offset. */
export const WALL = { radius: 2000, step: 5.2, rowH: 224 } as const

/** Slots per row and where the "List your agent" tiles sit, before any shortening. Two "List your agent" tiles in all. */
const PLAN: Record<HorizonRowKey, { max: number; slots: number; ctas: number[]; ampDeg: number; durS: number; reverse: boolean }> = {
  top: { max: 14, slots: 15, ctas: [10], ampDeg: 3.12, durS: 84, reverse: false },
  middle: { max: 19, slots: 19, ctas: [], ampDeg: 4.68, durS: 66, reverse: true },
  bottom: { max: 14, slots: 15, ctas: [4], ampDeg: 3.12, durS: 102, reverse: false },
}
export const ROW_KEYS: readonly HorizonRowKey[] = ['top', 'middle', 'bottom']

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
 * Every operator key of an agent. `shared` holds first words that start two or more listed names. The Marque reference
 * agents are one operator (Marque), whatever owner address each was registered from, so they take their turn with
 * every other operator and are spread over the wall like any operator's agents, not gathered in its centre
 * (Francis, 21 Dec 2026). Artwork is keyed separately (artKey), so two operators with one picture are still one picture.
 */
export function familiesOf(a: { name: string; owner?: string | null; reference: boolean }, shared: ReadonlySet<string>): string[] {
  const brand = brandOf(a.name)
  const word = firstWordOf(a.name)
  const keys = [
    a.reference ? 'operator:marque-reference' : null,
    a.owner && !a.reference ? `owner:${a.owner.toLowerCase()}` : null,
    brand ? `brand:${brand}` : null,
    word && shared.has(word) ? `brand:${word}` : null,
  ]
  return [...new Set(keys.filter((k): k is string => k !== null))]
}

const overlaps = (a: readonly string[], b: readonly string[]) => a.some((k) => b.includes(k))

/** One agent's shared portrait record (lib/registry-image.ts PortraitRecord), as the wall reads it. */
export interface PortraitInfo { ok: boolean; sha?: string; dhash?: string }

export interface WallOptions {
  /** First words that start two or more listed names (see familiesOf). */
  shared?: ReadonlySet<string>
  /**
   * The shared portrait records by agent id. An agent with no record, or a record that is not ok, has no picture on the
   * wall (it is never drawn with a platform mark). Null when the store could not be read: then only reference portraits
   * are drawn, since nothing says which registered pictures load.
   */
  portraits?: ReadonlyMap<string, PortraitInfo> | null
}

/** A listed agent's tile, at `now`. Pulled agents never reach this list. */
export function horizonAgent(r: MarketRow, now = Date.now(), opts: WallOptions = {}): HorizonAgent {
  const terms = termsOf(r.commerce, now)
  const nets = r.networks ?? (r.commerce.chainId === 97 ? [97] : [56])
  let state: HorizonState
  let label: string
  if (terms.state === 'fresh' && terms.chainId === 56 && terms.priceLabel) { state = 'live'; label = terms.priceLabel }
  else if (terms.state === 'fresh' && terms.chainId === 97 && !nets.includes(56)) { state = 'test'; label = 'Testnet' }
  else if (r.commerce.state === 'preview_only' || (r.previewable && r.liveness !== 'down')) { state = 'prev'; label = 'Preview only' }
  else { state = 'off'; label = 'No live price' }
  const brand = avatarSource({ id: r.agentId, reference: r.isReference, imageUrl: r.identity.imageUrl, size: 132 })
  const ident = /^(56|97):(?:0x[0-9a-fA-F]{40}:)?([1-9]\d{0,19})$/.exec(r.agentId)
  const record = opts.portraits?.get(r.agentId)
  // A reference agent's designed portrait; otherwise the registration's own picture through the image proxy, only once
  // the proxy has checked and stored it. The proxy reads every declared https, ipfs:// and inline image, not only the
  // indexer's copy, so this is the whole registered catalogue.
  const picture = brand.kind === 'brand' ? { src: brand.src, srcSet: brand.srcSet as string | undefined, key: `brand:${brand.src}` }
    : ident && record?.ok ? { src: `/img/agent/${ident[1]}/${ident[2]}`, srcSet: undefined, key: record.sha ? `sha:${record.sha}` : `agent:${r.agentId}` }
      : null
  const agent: HorizonAgent = {
    id: r.agentId, name: r.name, href: agentHref(r.agentId), category: r.category, reference: r.isReference,
    imageUrl: r.identity.imageUrl, state, label,
    families: familiesOf({ name: r.name, owner: r.owner, reference: r.isReference }, opts.shared ?? new Set()),
    art: picture !== null, imageSrc: picture?.src ?? null, artKey: picture?.key ?? null,
    ...(picture?.srcSet ? { imageSrcSet: picture.srcSet } : {}),
  }
  return agent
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
  let free = slots.filter((s) => !s.skip).length
  for (const { s, i } of order) {
    if (s.skip || !pool.length) continue
    const near = placed.filter((p) => (p.x - s.x) ** 2 + (p.y - s.y) ** 2 <= 4.1).map((p) => p.f)
    // Two slots apart where possible; otherwise at least not touching, across or between rows.
    const touching = placed.filter((p) => (p.x - s.x) ** 2 + (p.y - s.y) ** 2 <= 1.1).map((p) => p.f)
    // With no operator quota, one operator can hold many of a row's agents. Once its agents left are about half the
    // free slots, it goes in at every slot that does not touch another of its own, or they would end up side by side
    // at the row's ends.
    const left = new Map<string, number>()
    for (const a of pool) for (const f of a.families) left.set(f, (left.get(f) ?? 0) + 1)
    const urgent = (a: T) => a.families.some((f) => (left.get(f) ?? 0) * 2 >= free - 1)
    free--
    let pick = pool.findIndex((a) => urgent(a) && !touching.some((f) => overlaps(f, a.families)))
    if (pick < 0) pick = pool.findIndex((a) => !near.some((f) => overlaps(f, a.families)))
    if (pick < 0) pick = pool.findIndex((a) => !touching.some((f) => overlaps(f, a.families)))
    if (pick < 0) pick = 0
    const a = pool.splice(pick, 1)[0]!
    out[i] = a
    placed.push({ x: s.x, y: s.y, f: a.families })
  }
  return out
}

/**
 * How many slots a row gets and where its "List your agent" tiles go: one slot per pictured agent plus the row's own
 * "List your agent" tiles (two on the wall in all), never a spare slot. With fewer agents the row is shorter, centred on
 * the wall, and its "List your agent" tile keeps its relative place. Nothing else fills a row.
 */
export function rowPlan(row: HorizonRowKey, agents: number): { slots: number; ctas: number[] } {
  const p = PLAN[row]
  const full = p.slots
  const slots = Math.min(full, Math.min(agents, p.max) + p.ctas.length)
  if (slots === full) return { slots, ctas: p.ctas }
  const ctas = p.ctas.map((k) => (slots <= 1 ? 0 : Math.round((k / (full - 1)) * (slots - 1))))
  const unique = [...new Set(ctas)]
  while (unique.length < Math.min(p.ctas.length, slots)) unique.push([...Array(slots).keys()].reverse().find((k) => !unique.includes(k))!)
  return { slots, ctas: unique.sort((a, b) => a - b) }
}

/** Pictured agents kept per tile to replace a picture that fails to load in the browser. */
export const RESERVES_PER_TILE = 2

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

/** Bits that differ between two 64-bit hex difference hashes. */
function hamming(a: string, b: string): number {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b), n = 0
  while (x) { n += Number(x & 1n); x >>= 1n }
  return n
}
/** A difference hash with too little structure (a flat or nearly flat picture) says nothing about sameness. */
const informative = (h: string) => { const n = hamming(h, '0000000000000000'); return n >= 8 && n <= 56 }
/** Pictures within this many bits are one artwork re-encoded or resized. */
export const SAME_ART_BITS = 5

/**
 * One key per artwork across the agents: the same raster bytes (sha) are one artwork, and so are informative difference
 * hashes within SAME_ART_BITS. Reference portraits keep their own keys.
 */
export function clusterArt(agents: readonly HorizonAgent[], portraits: ReadonlyMap<string, PortraitInfo> | null | undefined): void {
  const withHash = agents.filter((a) => a.artKey && portraits?.get(a.id)?.dhash && informative(portraits.get(a.id)!.dhash!))
  const parent = new Map<string, string>()
  const find = (k: string): string => { let r = k; while (parent.get(r) && parent.get(r) !== r) r = parent.get(r)!; return r }
  for (const a of agents) if (a.artKey) parent.set(a.artKey, parent.get(a.artKey) ?? a.artKey)
  for (let i = 0; i < withHash.length; i++) {
    for (let j = i + 1; j < withHash.length; j++) {
      const a = withHash[i]!, b = withHash[j]!
      if (hamming(portraits!.get(a.id)!.dhash!, portraits!.get(b.id)!.dhash!) <= SAME_ART_BITS) {
        const ra = find(a.artKey!), rb = find(b.artKey!)
        if (ra !== rb) parent.set(rb < ra ? ra : rb, rb < ra ? rb : ra)
      }
    }
  }
  for (const a of agents) if (a.artKey) a.artKey = find(a.artKey)
}

/** An agent's operator, for ordering: its first family key, or itself when it has none. */
const operatorOf = (a: HorizonAgent) => a.families[0] ?? `agent:${a.id}`

/**
 * The wall's agents in draw order, at most `max`: rounds over operators, so every operator gets one tile before any
 * operator gets a second, then a third, and so on (no fixed quota: with few operators the rows still fill). Within a
 * round the incoming order holds. A picture already taken (the same artwork under another agent) is skipped, so one
 * artwork appears once on the wall. Returns the picked agents and the unpicked ones with distinct pictures (reserves).
 */
export function pickWall(ordered: readonly HorizonAgent[], max: number): { picked: HorizonAgent[]; spare: HorizonAgent[] } {
  const art = new Set<string>()
  const distinct: HorizonAgent[] = []
  for (const a of ordered) {
    if (!a.art || !a.artKey || art.has(a.artKey)) continue
    art.add(a.artKey)
    distinct.push(a)
  }
  const rounds: HorizonAgent[][] = []
  const seen = new Map<string, number>()
  for (const a of distinct) {
    // Every family key of the agent counts: a second agent of any of its operators waits for the next round.
    const n = Math.max(0, ...a.families.map((f) => seen.get(f) ?? 0), seen.get(operatorOf(a)) ?? 0)
    ;(rounds[n] ??= []).push(a)
    for (const f of [...a.families, operatorOf(a)]) seen.set(f, n + 1)
  }
  const all = rounds.flat()
  return { picked: all.slice(0, max), spare: all.slice(max) }
}

/**
 * How many agents each row gets from `n`: the middle row fills first (it is the widest and sits at eye level), the
 * rest is split between the top and bottom rows, which are shortened and stay centred when there are not enough.
 */
export function rowTargets(n: number): Record<HorizonRowKey, number> {
  const middle = Math.min(PLAN.middle.max, n)
  const rest = n - middle
  const top = Math.min(PLAN.top.max, Math.ceil(rest / 2))
  const bottom = Math.min(PLAN.bottom.max, rest - top)
  return { top, middle, bottom }
}

/**
 * Deals the ordered agents to the rows in turn, each step to the row least full against its target (middle first on a
 * tie), so the strongest agents sit near the centre of every row rather than all in one.
 */
export function dealRows(picked: readonly HorizonAgent[], targets: Record<HorizonRowKey, number>): Record<HorizonRowKey, HorizonAgent[]> {
  const out: Record<HorizonRowKey, HorizonAgent[]> = { top: [], middle: [], bottom: [] }
  const tie: HorizonRowKey[] = ['middle', 'top', 'bottom']
  for (const a of picked) {
    const open = tie.filter((k) => out[k].length < targets[k])
    if (!open.length) break
    const k = open.reduce((best, x) => (out[x].length / targets[x] < out[best].length / targets[best] ? x : best))
    out[k].push(a)
  }
  return out
}

/** Draw order: hireable now at a mainnet price first (outside builders, then reference agents), then every other agent, each tier in a new order each hour. */
function drawOrder(list: readonly HorizonAgent[], rnd: () => number): HorizonAgent[] {
  const pictured = list.filter((a) => a.art)
  const tiers = [
    pictured.filter((a) => a.state === 'live' && !a.reference),
    pictured.filter((a) => a.state === 'live' && a.reference),
    pictured.filter((a) => a.state !== 'live'),
  ]
  return tiers.flatMap((tier) => shuffled(tier, rnd))
}

/** The three rows from the marketplace's listed agents, in one pool. */
export function horizonRows(rows: readonly MarketRow[], now = Date.now(), opts: Pick<WallOptions, 'portraits'> = {}): HorizonRow[] {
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
  const agents = unique.map((r) => horizonAgent(r, now, { ...opts, shared }))
  clusterArt(agents, opts.portraits)
  const rnd = seeded(Math.floor(now / 3_600_000))
  const capacity = ROW_KEYS.reduce((n, k) => n + PLAN[k].max, 0)
  const { picked, spare } = pickWall(drawOrder(agents, rnd), capacity)
  const dealt = dealRows(picked, rowTargets(picked.length))
  const placed: Array<{ x: number; y: number; f: readonly string[] }> = []
  let tileNo = 0
  const tileCount = picked.length
  return ROW_KEYS.map((key, ri) => {
    const plan = PLAN[key]
    const shown = dealt[key]
    const { slots, ctas } = rowPlan(key, shown.length)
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
      else if (a) {
        // Reserves are handed out across the whole wall in turn; each is a picture shown nowhere else.
        const mine = spare.filter((_, i) => i % Math.max(1, tileCount) === tileNo)
        tiles.push({ kind: 'agent', k, c, agent: a, reserves: mine.slice(0, RESERVES_PER_TILE), delayMs, angle })
        tileNo++
      }
    }
    return { key, tiles, ampDeg: plan.ampDeg, durS: plan.durS, reverse: plan.reverse }
  })
}
