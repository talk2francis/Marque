import { describe, expect, it } from 'vitest'
import type { MarketRow } from '../register/market-model'
import { pickAgents } from './agents'
import { stagger } from './Gauge'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const LATER = '2026-12-20T12:10:00Z'
const EARLIER = '2026-12-20T11:50:00Z'
const U = { address: '0x00000000000000000000000000000000000000aa', symbol: 'U', decimals: 18 }

function row(id: string, o: { jobs?: number; reference?: boolean; live?: boolean; chainId?: 56 | 97 } = {}): MarketRow {
  const live = o.live ?? true
  const chainId = o.chainId ?? 56
  return {
    agentId: `${chainId}:${id}`, tokenId: id, name: `Agent ${id}`, category: 'health_factor', isReference: o.reference ?? false, identityCount: 1,
    ownerLabel: null, host: null, networks: [chainId],
    identity: { imageUrl: null, description: `  Does   one thing\nwell `, contractAddress: null, website: null, x402: false, registeredAt: null },
    liveness: 'live', latencyMs: null, interfaces: [], protocols: [], price: null, priceProvenance: null,
    commerce: {
      state: 'hireable', serviceId: 1, chainId, provider: null, priceRaw: '50000000000000000', token: U, signedQuote: true,
      quotedAt: EARLIER, quoteExpiresAt: live ? LATER : EARLIER, deliveredJobs: o.jobs ?? 0, failure: null,
    },
    warrant: { status: 'untested', testId: null, date: null, failedField: null },
    qual: 'callable', previewable: false, hireBlockedReason: null,
  } as unknown as MarketRow
}

describe('pickAgents', () => {
  it('keeps only live mainnet prices, most escrow-paid jobs first', () => {
    const picks = pickAgents([row('1', { jobs: 2 }), row('2', { jobs: 9, live: false }), row('3', { jobs: 5 }), row('4', { jobs: 7, chainId: 97 })], NOW)
    expect(picks.map((p) => p.agentId)).toEqual(['56:3', '56:1'])
    expect(picks[0]!.priceLabel).toBe('0.05 U')
    expect(picks[0]!.href).toBe('/agents/56/3')
    expect(picks[0]!.blurb).toBe('Does one thing well')
  })
  it('prefers an outside builder over a Marque reference agent when jobs are equal', () => {
    const picks = pickAgents([row('10', { jobs: 3, reference: true }), row('11', { jobs: 3 })], NOW)
    expect(picks.map((p) => p.agentId)).toEqual(['56:11', '56:10'])
    expect(picks[1]!.reference).toBe(true)
  })
  it('returns nothing when no agent has a live price', () => {
    expect(pickAgents([row('20', { live: false })], NOW)).toEqual([])
  })
})

describe('gauge label stagger (D9)', () => {
  it('drops close labels to a second line, on phones or everywhere', () => {
    expect(stagger([0.083, 0.29, 0.5, 0.92])).toEqual(['', 'alt', '', ''])
    expect(stagger([0.3, 0.35, 0.7])).toEqual(['', 'altAll', ''])
  })
})
