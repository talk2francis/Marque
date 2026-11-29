import { describe, expect, it } from 'vitest'
import { OPERATOR, operatorLine } from './operator'

describe('operator line', () => {
  it('is hidden while the registration is pending', () => {
    expect(OPERATOR.rcNumber).toBeNull()
    expect(operatorLine()).toBeNull()
  })
  it('names the company, registry, RC number, office wording and notice address once registered', () => {
    const line = operatorLine({ ...OPERATOR, rcNumber: '1234567' })
    expect(line).toContain('Marque Labs Limited')
    expect(line).toContain('RC 1234567')
    expect(line).toContain('registered office as recorded with the Corporate Affairs Commission')
    expect(line).toContain('legal@marque.trade')
  })
})
