import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ackText, factLines, hireFacts } from './hire-facts'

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

describe('a spot check is not a pass', () => {
  const checked = { pulled: null, warranted: null, checked: { at: '2026-11-30T05:00:00Z', via: 'check' as const, ref: '1', onMainnet: false } }
  it('needs confirmation when a spot check is all there is', () => {
    const f = hireFacts({ ...base!, standing: checked }, 56, '1')
    expect(f.tested.state).toBe('checked')
    expect(f.needsAck).toBe(true)
    expect(ackText(f, 'Vitals')).toContain('has had a spot check, but has no current full test pass')
  })
  it('does not hide an old result', () => {
    const f = hireFacts({ ...base!, standing: checked, warrant: { status: 'untested', testId: 'MCS-HF-1', date: '2026-10-25T00:00:00Z', failedField: null } }, 56, '1')
    expect(f.tested.state).toBe('stale')
    expect(f.needsAck).toBe(true)
    expect(factLines(f).tested).toContain('25 Oct 2026, too old to count. Separately, an answer it gave on 30 Nov 2026')
    expect(ackText(f, 'Vitals')).toContain('too old to count')
  })
  it('does not hide a failed test', () => {
    const f = hireFacts({ ...base!, standing: checked, warrant: { status: 'failed', testId: 'MCS-HF-1', date: '2026-11-29T00:00:00Z', failedField: 'hf' } }, 56, '1')
    expect(f.tested.state).toBe('failed')
    expect(f.needsAck).toBe(true)
    expect(factLines(f).tested).toContain('Failed its latest test (MCS-HF-1) on 29 Nov 2026')
    expect(factLines(f).tested).toContain('spot check')
  })
  it('a current full pass still needs no confirmation', () => {
    const f = hireFacts({ ...base!, standing: { ...checked, warranted: { at: '2026-11-29T10:00:00Z', testId: 'MCS-HF-1', onMainnet: false } } }, 56, '1')
    expect(f.needsAck).toBe(false)
    expect(f.spotCheckedAt).toBeNull()
  })
  it('does not call a passed but pulled agent untested', () => {
    const f = hireFacts({ ...base!, standing: { pulled: { reason: 'undelivered', text: 'Left a job to expire', at: '2026-11-20', ref: null }, checked: null, warranted: { at: '2026-11-29T10:00:00Z', testId: 'MCS-HF-1', onMainnet: false } } }, 56, '1')
    expect(f.needsAck).toBe(true)
    expect(ackText(f, 'A')).toBe('A is off the Ready list. I understand I may lose the payment if the answer is wrong.')
  })
  it('says so when the status could not be read', () => {
    expect(ackText(null, 'A')).toContain('could not be read')
  })
})

describe('the hire sheet', () => {
  // A long task with no spaces widened the sheet, which cut off the warning and confirmation boxes.
  it('wraps a long task, so the warning is not cut off', () => {
    const css = readFileSync(new URL('../app/_components/hire/hire.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.hs-task \{[^}]*overflow-wrap: anywhere/)
  })
})
