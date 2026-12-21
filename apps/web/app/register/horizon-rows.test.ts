import { describe, expect, it } from 'vitest'
import { arrange, brandOf, familiesOf, firstWordOf, horizonAgent, horizonRows, rowPlan, MIN_SLOTS } from './horizon-rows'
import type { MarketRow } from './market-model'
import { EMPTY_TRACK } from '../../lib/agent-track'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const LATER = '2026-12-20T12:10:00Z'
const EARLIER = '2026-12-20T11:50:00Z'
const U = { address: '0x00000000000000000000000000000000000000aa', symbol: 'U', decimals: 18 }

type Kind = 'live' | 'lapsed' | 'test' | 'prev' | 'off' | 'down'
function row(id: string, kind: Kind, extra: Partial<MarketRow> = {}): MarketRow {
  const chainId = kind === 'test' ? 97 : 56
  const fresh = kind === 'live' || kind === 'test'
  return {
    agentId: `${chainId}:${id}`, tokenId: id, name: `Agent ${id}`, category: 'yield', isReference: false, identityCount: 1, ownerLabel: null, host: null,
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

describe('horizonAgent', () => {
  it('puts a live mainnet quote in Hire now with its price', () => {
    const { group, agent } = horizonAgent(row('1', 'live'), NOW)
    expect(group).toBe('hire')
    expect(agent.state).toBe('live')
    expect(agent.label).toMatch(/U$/)
    expect(agent.href).toBe('/agents/56/1')
  })
  it('never shows a lapsed quote as live', () => {
    const { group, agent } = horizonAgent(row('2', 'lapsed'), NOW)
    expect(group).toBe('off')
    expect(agent.label).toBe('No live price')
  })
  it('puts testnet-only agents and previews in Preview only', () => {
    expect(horizonAgent(row('3', 'test'), NOW)).toMatchObject({ group: 'preview', agent: { state: 'test', label: 'Testnet', href: '/agents/97/3' } })
    expect(horizonAgent(row('4', 'prev'), NOW)).toMatchObject({ group: 'preview', agent: { state: 'prev', label: 'Preview only' } })
  })
  it('puts unanswering agents in Not hireable now', () => {
    expect(horizonAgent(row('5', 'down'), NOW)).toMatchObject({ group: 'off', agent: { label: 'No live price' } })
  })
})

describe('rowPlan', () => {
  it('keeps the full row and its "List your agent" slots when there are enough agents', () => {
    expect(rowPlan('preview', 40)).toEqual({ slots: 15, ctas: [10] })
    expect(rowPlan('hire', 40)).toEqual({ slots: 19, ctas: [] })
    expect(rowPlan('off', 40)).toEqual({ slots: 15, ctas: [4] })
  })
  it('shortens to at least nine slots and fills the rest with "List your agent"', () => {
    for (const g of ['preview', 'hire', 'off'] as const) {
      for (const n of [0, 1, 5, 9, 12]) {
        const p = rowPlan(g, n)
        expect(p.slots).toBeGreaterThanOrEqual(MIN_SLOTS)
        expect(new Set(p.ctas).size).toBe(p.ctas.length)
        expect(p.slots - p.ctas.length).toBeLessThanOrEqual(n)
      }
    }
  })
})

describe('horizonRows', () => {
  const make = (n: number, kind: Kind, prefix: string) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`, kind))
  for (const n of [0, 5, 40]) {
    it(`never leaves a blank slot or repeats an agent with ${n} agents per group`, () => {
      const rows = horizonRows([...make(n, 'prev', 'p'), ...make(n, 'live', 'l'), ...make(n, 'off', 'o')], true, NOW)
      expect(rows.map((r) => r.group)).toEqual(['preview', 'hire', 'off'])
      const ids = rows.flatMap((r) => r.tiles.flatMap((t) => (t.kind === 'agent' ? [t.agent.id] : [])))
      expect(new Set(ids).size).toBe(ids.length)
      for (const r of rows) {
        expect(r.tiles.length).toBeGreaterThanOrEqual(MIN_SLOTS)
        expect(r.tiles.every((t) => t.kind === 'agent' || t.kind === 'cta')).toBe(true)
        expect(r.count).toBe(n)
      }
    })
  }
  it('drops the counts when the list was capped', () => {
    expect(horizonRows(make(3, 'live', 'l'), false, NOW).every((r) => r.count === null)).toBe(true)
  })
  it('shows outside builders before Marque reference agents in Hire now, strongest at the centre', () => {
    const list = [row('r1', 'live', { isReference: true }), row('a', 'live'), row('b', 'live')]
    const hire = horizonRows(list, true, NOW)[1]!
    const centre = hire.tiles.filter((t) => t.kind === 'agent').sort((x, y) => Math.abs(x.c) - Math.abs(y.c))[0]
    expect(centre && centre.kind === 'agent' ? centre.agent.reference : null).toBe(false)
  })
})

describe('arrange', () => {
  it('keeps the same avatar apart when another choice exists', () => {
    const slots = [-1, 0, 1].map((x) => ({ x, y: 0, skip: false }))
    const out = arrange(slots, [{ families: ['a'] }, { families: ['a', 'x'] }, { families: ['b'] }])
    expect(out[1]?.families).toEqual(['a'])
    expect(out.filter((x) => x?.families.includes('a')).length).toBe(2)
    // Two "a" tiles cannot both avoid the middle "a" in three slots, but the second pick took "b" first.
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
  it('keys a shared first word, the owner and the avatar, but never a reference agent by owner', () => {
    expect(firstWordOf('BORT Swap Core #10934')).toBe('bort')
    expect(firstWordOf('Mandate Range-1')).toBe('mandate')
    expect(firstWordOf('The Agent')).toBeNull()
    const shared = new Set(['mandate', 'pokter'])
    expect(familiesOf({ name: 'Mandate Range-1', owner: '0xAB', reference: false, src: 'img-1' }, shared)).toEqual(['img-1', 'owner:0xab', 'brand:mandate'])
    expect(familiesOf({ name: 'Pokter Facts Evidence', owner: null, reference: false, src: 'img-2' }, shared))
      .toEqual(expect.arrayContaining(familiesOf({ name: 'Gridloom by Pokter', owner: null, reference: false, src: 'img-3' }, shared).filter((k) => k.startsWith('brand:'))))
    expect(familiesOf({ name: 'Keel', owner: '0xAB', reference: true, src: 'keel' }, shared)).toEqual(['keel'])
  })
  it('treats a first word another name declares as its brand as the same family', () => {
    const list = [row('1', 'live', { name: 'Gridloom by Pokter' }), row('2', 'live', { name: 'Pokter Facts Evidence' }), row('3', 'live', { name: 'Other' })]
    const hire = horizonRows(list, true, NOW)[1]!
    expect(hire.tiles.filter((t) => t.kind === 'agent' && /Pokter/.test(t.agent.name)).length).toBe(1)
  })
  it('keeps six agents of one operator apart in Hire now', () => {
    const NOW2 = Date.parse('2026-12-20T12:00:00Z')
    const list = [
      ...Array.from({ length: 6 }, (_, i) => row(`b${i}`, 'live', { name: `Brain on BNB \u2014 Service ${i}` })),
      ...Array.from({ length: 12 }, (_, i) => row(`o${i}`, 'live', { name: `Other ${i}` })),
    ]
    const hire = horizonRows(list, true, NOW2)[1]!
    const fam = hire.tiles.map((t) => (t.kind === 'agent' ? t.agent.families : null))
    for (let i = 1; i < fam.length; i++) {
      const a = fam[i], b = fam[i - 1]
      if (a && b && a.some((k) => b.includes(k))) throw Error(`same family side by side at ${i}`)
    }
  })
})

describe('the wall picks', () => {
  const make = (n: number, kind: Kind, prefix: string, extra: Partial<MarketRow> = {}) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`, kind, extra))
  it('shows at most one of an operator per row and two on the wall, and at most two "List your agent" tiles', () => {
    const brand = (n: number, kind: Kind, p: string) => make(n, kind, p).map((r, i) => ({ ...r, name: `Brain on BNB \u2014 S${p}${i}` }))
    const owned = (n: number, kind: Kind, p: string) => make(n, kind, p).map((r, i) => ({ ...r, name: `Series ${p}${i}`, owner: '0x97e8' }))
    const rows = horizonRows([...brand(6, 'live', 'h'), ...make(30, 'live', 'x'), ...brand(4, 'off', 'o'), ...owned(9, 'off', 'w'), ...make(30, 'off', 'y'), ...make(30, 'prev', 'z')], true, NOW)
    const count = (key: string) => rows.map((r) => r.tiles.flatMap((t) => (t.kind === 'agent' && t.agent.families.includes(key) ? [1] : [])).length)
    for (const key of ['brand:brain on bnb', 'owner:0x97e8', 'brand:series']) {
      const fams = count(key)
      for (const f of fams) expect(f).toBeLessThanOrEqual(1)
      expect(fams.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2)
    }
    expect(rows.flatMap((r) => r.tiles).filter((t) => t.kind === 'cta').length).toBeLessThanOrEqual(2)
  })
  it('prefers agents with their own picture to the generated mark', () => {
    const pictured = make(25, 'live', 'p')
    const bare = make(25, 'live', 'b', { identity: { imageUrl: null, description: null, contractAddress: null, website: null, x402: false, registeredAt: null } } as Partial<MarketRow>)
    const hire = horizonRows([...bare, ...pictured], true, NOW)[1]!
    expect(hire.tiles.every((t) => t.kind !== 'agent' || t.agent.art)).toBe(true)
  })
  it('treats a declared picture the image proxy could not serve as no picture', () => {
    // Numeric ids, so each declared 8004scan picture is served through /img/agent/56/<id>.
    const all = make(50, 'live', 'n').map((r, i) => ({ ...r, tokenId: String(i + 1), agentId: `56:${i + 1}`, name: `Agent ${i + 1}` }))
    const gone = new Set(all.slice(0, 25).map((r) => `/img/agent/56/${r.tokenId}`))
    const hire = horizonRows(all, true, NOW, { noArt: (src) => gone.has(src) })[1]!
    const shown = hire.tiles.flatMap((t) => (t.kind === 'agent' ? [t.agent] : []))
    expect(shown.length).toBe(19)
    expect(shown.every((a) => a.art && Number(a.id.split(':')[1]) > 25)).toBe(true)
  })
  it('draws the same wall within an hour and may differ the next', () => {
    const list = [...make(30, 'live', 'l'), ...make(20, 'off', 'o')]
    const ids = (n: number) => horizonRows(list, true, n)[1]!.tiles.map((t) => (t.kind === 'agent' ? t.agent.id : '+')).join()
    expect(ids(NOW)).toBe(ids(NOW + 60_000))
    const later = Array.from({ length: 6 }, (_, h) => ids(NOW + (h + 1) * 3_600_000))
    expect(later.some((x) => x !== ids(NOW))).toBe(true)
  })
})
