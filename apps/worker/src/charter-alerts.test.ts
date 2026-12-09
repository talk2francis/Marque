import { describe, expect, it, vi } from 'vitest'
vi.mock('@marque/db', () => ({ chartersDb: () => ({}) }))
vi.mock('@marque/commerce', () => ({ chainClient: () => ({}) }))
import { charterEvents, type CharterReading } from './charter-alerts.js'
import type { Readiness } from '@marque/charters'

const reading = (canAct: Readiness['canAct'], blocked: Array<[string, string]>, key = '97:0xabc'): CharterReading => ({
  key, label: 'Loan Guard 0xad4d…f6ed on BSC testnet', url: 'https://marque.trade/charters/97/0xad4d',
  readiness: { canAct, blockNumber: '1', readAt: '', checks: [{ id: 'term', status: 'ok', detail: '' }, ...blocked.map(([id, detail]) => ({ id: id as never, status: 'blocked' as const, detail }))] },
})

describe('charter owner alerts', () => {
  it('first reading, nothing blocked: no message, state recorded', () => {
    expect(charterEvents({}, [reading('yes', [])])).toEqual({ events: [], state: { '97:0xabc': [] } })
  })
  it('a check newly blocks it: one message naming why', () => {
    const r = charterEvents({ '97:0xabc': [] }, [reading('blocked', [['allowance', 'The USDT allowance you gave it is below its smallest repayment.']])])
    expect(r.events).toHaveLength(1)
    expect(r.events[0]!.text).toContain('cannot act until this is fixed. The USDT allowance')
    expect(r.state['97:0xabc']).toEqual(['allowance'])
  })
  it('still blocked for the same reason: silent; a second reason: one more message', () => {
    expect(charterEvents({ '97:0xabc': ['allowance'] }, [reading('blocked', [['allowance', 'a']])]).events).toEqual([])
    const r = charterEvents({ '97:0xabc': ['allowance'] }, [reading('blocked', [['allowance', 'a'], ['market', 'Venus has paused repayments in USDT.']])])
    expect(r.events.map((e) => e.text)).toEqual([expect.stringContaining('Venus has paused repayments')])
  })
  it('cleared: one recovery message', () => {
    const r = charterEvents({ '97:0xabc': ['market'] }, [reading('yes', [])])
    expect(r.events[0]!.text).toContain('no longer find a problem')
    expect(r.events[0]!.text).toContain('does not promise')
    expect(r.state['97:0xabc']).toEqual([])
  })
  it('an unreadable chain keeps the state and sends nothing', () => {
    expect(charterEvents({ '97:0xabc': ['market'] }, [reading('unknown', [])])).toEqual({ events: [], state: { '97:0xabc': ['market'] } })
    expect(charterEvents({}, [reading('unknown', [])])).toEqual({ events: [], state: {} })
  })
  it('settings that cannot be read never count as recovery', () => {
    const r = reading('unknown', []); r.readiness.checks = [{ id: 'term', status: 'unknown', detail: 'Its settings could not be read, so nothing was checked.' }]
    expect(charterEvents({ '97:0xabc': ['allowance'] }, [r])).toEqual({ events: [], state: { '97:0xabc': ['allowance'] } })
  })
  it('an ended charter drops out silently', () => {
    expect(charterEvents({ '97:0xabc': ['allowance'] }, [])).toEqual({ events: [], state: {} })
  })
  it('first reading already blocked: tells the owner', () => {
    expect(charterEvents({}, [reading('blocked', [['funding', 'Your wallet holds less USDT than its smallest repayment.']])]).events).toHaveLength(1)
  })
})
