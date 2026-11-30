import { describe, expect, it } from 'vitest'
import { OPERATOR, operatorLine } from './operator'

describe('operator line', () => {
  it('shows the pending line until there is an RC number, and does not claim the company is registered', () => {
    expect(OPERATOR.rcNumber).toBeNull()
    expect(operatorLine()).toBe(OPERATOR.pendingLine)
    expect(operatorLine()).toContain('is pending; the company is not registered yet')
    expect(operatorLine()).not.toMatch(/\bRC\b|a company registered with/)
  })
  it('names the company, registry, RC number, office wording and notice address once registered', () => {
    const line = operatorLine({ ...OPERATOR, rcNumber: '1234567' })
    expect(line).toContain('Marque Labs Limited')
    expect(line).toContain('RC 1234567')
    expect(line).toContain('registered office as recorded with the Corporate Affairs Commission')
    expect(line).toContain('legal@marque.trade')
    expect(line).not.toContain('pending')
  })
})
