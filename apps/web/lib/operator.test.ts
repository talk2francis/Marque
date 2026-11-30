import { describe, expect, it } from 'vitest'
import { OPERATOR, operatorLine } from './operator'

describe('operator line', () => {
  it('names the registered company, its number, jurisdiction, office by reference and notice address', () => {
    expect(OPERATOR.line).toBe('Marque is operated by Marque Labs Limited, a private company limited by shares incorporated in Nigeria (RC 10042016).')
    expect(operatorLine()).toContain("the address recorded for RC 10042016 on the Corporate Affairs Commission's public register (search.cac.gov.ng)")
    expect(operatorLine()).toContain('Legal notices: legal@marque.trade.')
  })
  it('has no pending wording and no street address', () => {
    expect(operatorLine()).not.toMatch(/pending|not registered|application|\b(street|road|avenue|close|crescent)\b/i)
  })
})
