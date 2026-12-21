import { describe, expect, it } from 'vitest'
import { arrange, brandOf, clusterArt, dealRows, familiesOf, firstWordOf, horizonAgent, horizonRows, pickWall, rowPlan, rowTargets, type PortraitInfo } from './horizon-rows'
import type { MarketRow } from './market-model'
import { EMPTY_TRACK } from '../../lib/agent-track'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const LATER = '2026-12-20T12:10:00Z'
const EARLIER = '2026-12-20T11:50:00Z'
const U = { address: '0x00000000000000000000000000000000000000aa', symbol: 'U', decimals: 18 }

type Kind = 'live' | 'lapsed' | 'test' | 'prev' | 'off' | 'down'
/** Token ids are numbers on chain: each test id gets its own, so /img/agent/<chain>/<token> applies. */
const TOKENS = new Map<string, string>()
const token = (id: string) => TOKENS.get(id) ?? (TOKENS.set(id, String(TOKENS.size + 1)), TOKENS.get(id)!)
function row(id: string, kind: Kind, extra: Partial<MarketRow> = {}): MarketRow {
  const chainId = kind === 'test' ? 97 : 56
  const fresh = kind === 'live' || kind === 'test'
  return {
    agentId: `${chainId}:${token(id)}`, tokenId: token(id), name: `Agent ${id}`, category: 'yield', isReference: false, identityCount: 1, ownerLabel: null, host: null,
    networks: [chainId as 56 | 97],
    identity: { imageUrl: `https://8004scan.io/img/${id}.webp`, description: null, contractAddress: null, website: null, x402: false, registeredAt: null },
    liveness: kind === 'down' ? 'down' : 'live', latencyMs: null, interfaces: [], protocols: [], price: null, priceProvenance: null,
    commerce: {
      state: fresh || kind === 'lapsed' ? 'hireable' : kind === 'prev' ? 'preview_only' : 'unavailable', serviceId: 1, chainId, provider: null,
      priceRaw: fresh || kind === 'lapsed' ? '50000000000000000' : null, token: fresh || kind === 'lapsed' ? U : null, signedQuote: true,
      quotedAt: EARLIER, quoteExpiresAt: kind === 'lapsed' ? EARLIER : fresh ? LATER : null, deliveredJobs: 0, failure: null,
    },
    warrant: { status: 'untested', testId: null, date: null, failedField: null },
    qual: 'callable', previewable: kind === 'prev', hireBlockedReason: null, track: EMPTY_TRACK(chainId),
    ...extra,
  } as MarketRow
}

/** Every agent's picture checked and stored, each a different artwork, unless told otherwise. */
const pictured = (list: readonly MarketRow[], over: Record<string, PortraitInfo> = {}) =>
  ({ portraits: new Map(list.map((r, i) => [r.agentId, over[r.agentId] ?? { ok: true, sha: `sha${i}` }])) })
const agentsOf = (rows: ReturnType<typeof horizonRows>) => rows.flatMap((r) => r.tiles.flatMap((t) => (t.kind === 'agent' ? [t.agent] : [])))

describe('horizonAgent', () => {
  it('shows a live mainnet quote with its price', () => {
    const agent = horizonAgent(row('1', 'live'), NOW)
    expect(agent.state).toBe('live')
    expect(agent.label).toMatch(/U$/)
    expect(agent.href).toMatch(/^\/agents\/56\/\d+$/)
  })
  it('never shows a lapsed quote as live', () => {
    expect(horizonAgent(row('2', 'lapsed'), NOW)).toMatchObject({ state: 'off', label: 'No live price' })
  })
  it('states testnet-only agents, previews and unanswering agents on their own tile', () => {
    expect(horizonAgent(row('3', 'test'), NOW)).toMatchObject({ state: 'test', label: 'Testnet' })
    expect(horizonAgent(row('4', 'prev'), NOW)).toMatchObject({ state: 'prev', label: 'Preview only' })
    expect(horizonAgent(row('5', 'down'), NOW)).toMatchObject({ state: 'off', label: 'No live price' })
  })
  it('is pictured only when the shared record says its picture loads, through the image proxy', () => {
    const r = row('6', 'live')
    expect(horizonAgent(r, NOW)).toMatchObject({ art: false, imageSrc: null })
    expect(horizonAgent(r, NOW, { portraits: new Map([[r.agentId, { ok: false }]]) }).art).toBe(false)
    expect(horizonAgent(r, NOW, { portraits: new Map([[r.agentId, { ok: true, sha: 'x' }]]) })).toMatchObject({ art: true, imageSrc: `/img/agent/56/${r.tokenId}`, artKey: 'sha:x' })
    // A registration whose picture is not on the indexer's host is still pictured once the proxy has stored it.
    const own = row('7', 'live', { identity: { imageUrl: null, description: null, contractAddress: null, website: null, x402: false, registeredAt: null } } as Partial<MarketRow>)
    expect(horizonAgent(own, NOW, { portraits: new Map([[own.agentId, { ok: true, sha: 'y' }]]) }).art).toBe(true)
  })
})

describe('rowPlan', () => {
  it('keeps the full row and its "List your agent" slots when there are enough agents', () => {
    expect(rowPlan('top', 40)).toEqual({ slots: 15, ctas: [10] })
    expect(rowPlan('middle', 40)).toEqual({ slots: 19, ctas: [] })
    expect(rowPlan('bottom', 40)).toEqual({ slots: 15, ctas: [4] })
  })
  it('is one slot per agent plus the row\'s own "List your agent" tile, never a spare slot', () => {
    for (const g of ['top', 'middle', 'bottom'] as const) {
      for (const n of [0, 1, 5, 9, 12]) {
        const p = rowPlan(g, n)
        expect(p.slots - p.ctas.length).toBe(n)
        expect(p.ctas.length).toBe(g === 'middle' ? 0 : 1)
      }
    }
  })
})

describe('rowTargets and dealRows', () => {
  it('fills the middle row first, then splits the rest between the outer rows', () => {
    expect(rowTargets(10)).toEqual({ top: 0, middle: 10, bottom: 0 })
    expect(rowTargets(19)).toEqual({ top: 0, middle: 19, bottom: 0 })
    expect(rowTargets(30)).toEqual({ top: 6, middle: 19, bottom: 5 })
    expect(rowTargets(47)).toEqual({ top: 14, middle: 19, bottom: 14 })
    expect(rowTargets(80)).toEqual({ top: 14, middle: 19, bottom: 14 })
  })
  it('spreads the strongest agents over every row', () => {
    const xs = Array.from({ length: 47 }, (_, i) => ({ id: String(i) }) as unknown as Parameters<typeof dealRows>[0][number])
    const d = dealRows(xs, rowTargets(47))
    expect([d.top.length, d.middle.length, d.bottom.length]).toEqual([14, 19, 14])
    expect(new Set(xs.slice(0, 3).map((x) => (d.middle.includes(x) ? 'm' : d.top.includes(x) ? 't' : 'b'))).size).toBe(3)
  })
})

describe('horizonRows', () => {
  const make = (n: number, kind: Kind, prefix: string) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`, kind))
  for (const n of [0, 5, 40]) {
    it(`never leaves a blank slot or repeats an agent, and keeps two "List your agent" tiles, with ${n} agents of each state`, () => {
      const list = [...make(n, 'prev', 'p'), ...make(n, 'live', 'l'), ...make(n, 'off', 'o')]
      const rows = horizonRows(list, NOW, pictured(list))
      expect(rows.map((r) => r.key)).toEqual(['top', 'middle', 'bottom'])
      const ids = agentsOf(rows).map((a) => a.id)
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids.length).toBe(Math.min(3 * n, 47))
      expect(rows.flatMap((r) => r.tiles).filter((t) => t.kind === 'cta').length).toBe(2)
    })
  }
  it('mixes every hiring state into one pool: a full wall from agents that are not hireable now', () => {
    const list = [...make(30, 'off', 'o'), ...make(30, 'prev', 'p')]
    const rows = horizonRows(list, NOW, pictured(list))
    expect(rows.map((r) => r.tiles.filter((t) => t.kind === 'agent').length)).toEqual([14, 19, 14])
  })
  it('fills the middle row before the outer rows when the pool is small', () => {
    const list = make(25, 'off', 'o')
    const rows = horizonRows(list, NOW, pictured(list))
    expect(rows.map((r) => r.tiles.filter((t) => t.kind === 'agent').length)).toEqual([3, 19, 3])
  })
  it('never draws an agent whose picture is not known to load, so no platform mark reaches the wall', () => {
    const list = [...make(20, 'live', 'a'), ...make(20, 'off', 'b')]
    const known = pictured(list.filter((_, i) => i % 2 === 0))
    const shown = agentsOf(horizonRows(list, NOW, known))
    expect(shown.length).toBe(20)
    expect(shown.every((a) => known.portraits.has(a.id) && a.art && a.imageSrc)).toBe(true)
    // The store could not be read: nothing says which registered pictures load, so none is drawn.
    expect(agentsOf(horizonRows(list, NOW, { portraits: null }))).toEqual([])
  })
  it('puts outside builders hireable now nearest the centre of the middle row', () => {
    const list = [row('r1', 'live', { isReference: true }), ...make(10, 'off', 'o'), row('a', 'live')]
    const mid = horizonRows(list, NOW, pictured(list))[1]!
    const centre = mid.tiles.filter((t) => t.kind === 'agent').sort((x, y) => Math.abs(x.c) - Math.abs(y.c))[0]
    expect(centre && centre.kind === 'agent' ? centre.agent.id : null).toBe(list.at(-1)!.agentId)
  })
})

describe('arrange', () => {
  it('keeps the same operator apart when another choice exists', () => {
    const slots = [-1, 0, 1].map((x) => ({ x, y: 0, skip: false }))
    const out = arrange(slots, [{ families: ['a'] }, { families: ['a', 'x'] }, { families: ['b'] }])
    expect(out[1]?.families).toEqual(['a'])
    expect(out.filter((x) => x?.families.includes('a')).length).toBe(2)
    expect(out[0]?.families).toEqual(['b'])
  })
})

describe('families', () => {
  it('reads a brand from separators and from "by" or "powered by"', () => {
    expect(brandOf('Brain on BNB \u2014 DeFi Agent')).toBe('brain on bnb')
    expect(brandOf('Mandate: Risk')).toBe('mandate')
    expect(brandOf('LAIL \u00b7 Auto-LP manager')).toBe('lail')
    expect(brandOf('Centreline by Pokter')).toBe('pokter')
    expect(brandOf('Trading Agent 3 by 4LPHA')).toBe('4lpha')
    expect(brandOf('Aave powered by HeyAnon')).toBe('heyanon')
    expect(brandOf('Hyperliquid Agent')).toBeNull()
  })
  it('keys a shared first word and the owner; every reference agent is one operator, never keyed by owner', () => {
    expect(firstWordOf('BORT Swap Core #10934')).toBe('bort')
    expect(firstWordOf('Mandate Range-1')).toBe('mandate')
    expect(firstWordOf('The Agent')).toBeNull()
    const shared = new Set(['mandate', 'pokter'])
    expect(familiesOf({ name: 'Mandate Range-1', owner: '0xAB', reference: false }, shared)).toEqual(['owner:0xab', 'brand:mandate'])
    expect(familiesOf({ name: 'Pokter Facts Evidence', owner: null, reference: false }, shared))
      .toEqual(familiesOf({ name: 'Gridloom by Pokter', owner: null, reference: false }, shared))
    expect(familiesOf({ name: 'Keel', owner: '0xAB', reference: true }, shared)).toEqual(['operator:marque-reference'])
    expect(familiesOf({ name: 'Bound', owner: '0xCD', reference: true }, shared)).toEqual(['operator:marque-reference'])
  })
  it('keeps two operators apart in a full row of only their agents where it can', () => {
    const list = [
      ...Array.from({ length: 3 }, (_, i) => row(`x${i}`, 'live', { name: `Agent x ${i}`, owner: '0xaa' })),
      ...Array.from({ length: 3 }, (_, i) => row(`y${i}`, 'live', { name: `Agent y ${i}`, owner: '0xbb' })),
    ]
    const hire = horizonRows(list, NOW, pictured(list))[1]!
    const owners = hire.tiles.map((t) => (t.kind === 'agent' ? t.agent.families[0] : null))
    for (let i = 1; i < owners.length; i++) expect(owners[i]).not.toBe(owners[i - 1])
  })
  it('keeps agents of one operator apart in a row', () => {
    const list = [
      ...Array.from({ length: 6 }, (_, i) => row(`b${i}`, 'live', { name: `Brain on BNB \u2014 Service ${i}` })),
      ...Array.from({ length: 12 }, (_, i) => row(`o${i}`, 'live', { name: `Agent other ${i}` })),
    ]
    const hire = horizonRows(list, NOW, pictured(list))[1]!
    const fam = hire.tiles.map((t) => (t.kind === 'agent' ? t.agent.families : null))
    for (let i = 1; i < fam.length; i++) {
      const a = fam[i], b = fam[i - 1]
      if (a && b && a.some((k) => b.includes(k))) throw Error(`same family side by side at ${i}`)
    }
  })
})

describe('the wall picks', () => {
  const make = (n: number, kind: Kind, prefix: string, extra: Partial<MarketRow> = {}) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`, kind, extra))
  it('spreads the reference agents over the wall instead of gathering them in the centre (live wall, 21 Dec)', () => {
    // As on the live wall: six reference agents hireable now, a few outside builders hireable now, the rest not.
    const refs = ['Keel', 'Sluicegate', 'Lattice', 'Bound', 'Tidemark', 'Redcell'].map((n, i) =>
      row(`ref${i}`, 'live', { name: n, isReference: true, owner: `0x${String(i).repeat(40)}` }))
    for (let hour = 0; hour < 48; hour++) {
      // Even hours: a pool smaller than the wall, so every reference agent is shown. Odd hours: more operators than
      // tiles, so the reference agents, one operator, wait their turn like any other (the rest are reserves).
      const others = hour % 2 ? 50 : 26
      const list = [...refs, ...make(3, 'live', `l${hour}-`), ...make(others, 'prev', `p${hour}-`), ...make(6, 'off', `o${hour}-`)]
      const rows = horizonRows(list, NOW + hour * 3_600_000, pictured(list))
      const at = rows.flatMap((r, ri) => r.tiles.flatMap((t) => (t.kind === 'agent' && t.agent.reference ? [{ x: t.c, y: ri }] : [])))
      if (hour % 2 === 0) expect(at.length).toBe(6)
      else expect(at.length).toBeGreaterThanOrEqual(1)
      for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) {
        const d = (at[i]!.x - at[j]!.x) ** 2 + (at[i]!.y - at[j]!.y) ** 2
        if (d <= 2.1) throw Error(`hour ${hour}: reference agents next to each other at ${JSON.stringify([at[i], at[j]])}`)
      }
      // Not all in the middle third of the wall.
      expect(at.filter((p) => Math.abs(p.x) <= 3).length).toBeLessThanOrEqual(3)
    }
  })
  it('gives every operator one tile before any operator a second, with no quota that leaves rows empty', () => {
    // Few operators, eight agents each, every picture different: the wall still fills all its rows.
    const op = (o: string, n: number, kind: Kind) => make(n, kind, `${o}${kind}`).map((r, i) => ({ ...r, name: `Agent ${o} ${kind} ${i}`, owner: `0x${o}` }))
    const list = [...op('a1', 8, 'live'), ...op('b2', 8, 'live'), ...op('c3', 8, 'live'), ...op('a1', 8, 'off'), ...op('d4', 8, 'off'), ...op('e5', 8, 'prev')]
    const rows = horizonRows(list, NOW, pictured(list))
    expect(rows.map((r) => r.tiles.filter((t) => t.kind === 'agent').length)).toEqual([14, 19, 14])
    expect(new Set(agentsOf(rows).map((a) => a.families.find((f) => f.startsWith('owner:')))).size).toBe(5)
  })
  it('pickWall takes rounds over operators, so a second agent of one waits for every other operator', () => {
    const ag = (id: string, f: string) => ({ id, families: [f], art: true, artKey: `sha:${id}` }) as unknown as Parameters<typeof pickWall>[0][number]
    const { picked, spare } = pickWall([ag('1', 'a'), ag('2', 'a'), ag('3', 'a'), ag('4', 'b'), ag('5', 'c')], 4)
    expect(picked.map((x) => x.id)).toEqual(['1', '4', '5', '2'])
    expect(spare.map((x) => x.id)).toEqual(['3'])
  })
  it('shows one artwork once on the wall, whether the same bytes or a re-encoded copy under another agent', () => {
    const list = make(30, 'live', 'd')
    const same = Object.fromEntries(list.slice(0, 10).map((r) => [r.agentId, { ok: true, sha: 'one' }]))
    const near = Object.fromEntries(list.slice(10, 20).map((r, i) => [r.agentId, { ok: true, sha: `n${i}`, dhash: i % 2 ? 'f0f0f0f0f0f0f0f0' : 'f0f0f0f0f0f0f0f1' }]))
    const shown = agentsOf(horizonRows(list, NOW, pictured(list, { ...same, ...near })))
    const keys = shown.map((a) => a.artKey)
    expect(new Set(keys).size).toBe(keys.length)
    expect(shown.filter((a) => same[a.id]).length).toBe(1)
    expect(shown.filter((a) => near[a.id]).length).toBe(1)
  })
  it('does not merge flat pictures by their difference hash', () => {
    const list = make(3, 'live', 'f')
    const a = horizonRows(list, NOW, pictured(list, Object.fromEntries(list.map((r, i) => [r.agentId, { ok: true, sha: `f${i}`, dhash: '0000000000000000' }]))))
    expect(agentsOf(a).length).toBe(3)
  })
  it('gives tiles reserves, each a picture shown nowhere else on the wall', () => {
    const list = [...make(40, 'live', 'r'), ...make(40, 'off', 's')]
    const rows = horizonRows(list, NOW, pictured(list))
    const tiles = rows.flatMap((r) => r.tiles.flatMap((t) => (t.kind === 'agent' ? [t] : [])))
    const all = [...tiles.map((t) => t.agent), ...tiles.flatMap((t) => t.reserves)]
    expect(new Set(all.map((a) => a.id)).size).toBe(all.length)
    expect(new Set(all.map((a) => a.artKey)).size).toBe(all.length)
    expect(tiles.filter((t) => t.reserves.length > 0).length).toBe(33)
  })
  it('clusterArt joins near pictures and keeps distinct ones apart', () => {
    const ag = (id: string, sha: string) => ({ id, artKey: `sha:${sha}` }) as unknown as Parameters<typeof clusterArt>[0][number]
    const xs = [ag('1', 'a'), ag('2', 'b'), ag('3', 'c')]
    clusterArt(xs, new Map([['1', { ok: true, dhash: '0f0f0f0f0f0f0f0f' }], ['2', { ok: true, dhash: '0f0f0f0f0f0f0f0e' }], ['3', { ok: true, dhash: 'f0f0f0f0f0f0f0f0' }]]))
    expect(xs[0]!.artKey).toBe(xs[1]!.artKey)
    expect(xs[2]!.artKey).not.toBe(xs[0]!.artKey)
  })
  it('draws the same wall within an hour and may differ the next', () => {
    const list = [...make(30, 'live', 'l'), ...make(20, 'off', 'o')]
    const opts = pictured(list)
    const ids = (n: number) => horizonRows(list, n, opts)[1]!.tiles.map((t) => (t.kind === 'agent' ? t.agent.id : '+')).join()
    expect(ids(NOW)).toBe(ids(NOW + 60_000))
    const later = Array.from({ length: 6 }, (_, h) => ids(NOW + (h + 1) * 3_600_000))
    expect(later.some((x) => x !== ids(NOW))).toBe(true)
  })
})
