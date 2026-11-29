import { describe, expect, it } from 'vitest'
import { factLines, hireFacts } from './hire-facts'

const base = {
  agentId: '56:1', tokenId: '1',
  warrant: { status: 'untested' as const, testId: null, date: null, failedField: null },
  standing: { pulled: null, checked: null, warranted: null },
  track: { jobs: { funded: 4, delivered: 3, settled: 3, refunded: 1, disputed: 0, fromTeam: 0, outsideDelivered: 2 } },
} as unknown as Parameters<typeof hireFacts>[0]

describe('hire facts', () => {
  it('an untested agent needs the buyer to confirm', () => {
    const f = hireFacts(base, 56, '1')
    expect(f.tested.state).toBe('untested')
    expect(f.needsAck).toBe(true)
    expect(factLines(f).tested).toBe('Never tested by Marque.')
    expect(factLines(f).delivered).toBe('3 of 4 paid jobs delivered, 1 refunded; 2 delivered to buyers outside the team.')
  })
  it('a warranted agent does not', () => {
    const f = hireFacts({ ...base!, standing: { pulled: null, checked: null, warranted: { at: '2026-11-25T10:00:00Z', testId: 'MCS-HF-1', onMainnet: false } } }, 56, '1')
    expect(f.tested.state).toBe('warranted')
    expect(f.needsAck).toBe(false)
    expect(factLines(f).tested).toContain('Passed its category\'s published test (MCS-HF-1) on 25 Nov 2026')
  })
  it('an old result is stale and needs confirmation', () => {
    const f = hireFacts({ ...base!, warrant: { status: 'warranted', testId: 'MCS-Y-1', date: '2026-10-01T00:00:00Z', failedField: null } }, 56, '1')
    expect(f.tested.state).toBe('stale')
    expect(f.needsAck).toBe(true)
    expect(factLines(f).tested).toContain('too old to count')
  })
  it('a pulled agent needs confirmation even with a check', () => {
    const f = hireFacts({ ...base!, standing: { pulled: { reason: 'undelivered', text: 'Left a job to expire', at: '2026-11-20', ref: null }, checked: { at: '2026-11-21', via: 'check', ref: 'x', onMainnet: false }, warranted: null } }, 56, '1')
    expect(f.needsAck).toBe(true)
    expect(f.pulled).toBe('Left a job to expire')
  })
  it('unknown when the row could not be read', () => {
    const f = hireFacts(null, 97, '9')
    expect(f.tested.state).toBe('unknown')
    expect(f.needsAck).toBe(true)
    expect(factLines(f).registered).toContain('#9 on BSC testnet')
  })
})

describe('hire facts dates', () => {
  it('normalises a Postgres timestamp to ISO', () => {
    const f = hireFacts({ ...base!, standing: { pulled: null, checked: null, warranted: { at: '2026-11-28 22:48:28.111576+01', testId: 'MCS-REB-1', onMainnet: false } } }, 56, '1')
    expect(f.tested.at).toBe('2026-11-28T21:48:28.111Z')
  })
})
