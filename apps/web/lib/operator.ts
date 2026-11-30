// Who operates Marque, for the terms, the privacy page and the footer. The registered office is given by reference to
// the public register. Never put a street address here.
const NAME = 'Marque Labs Limited', RC = '10042016'
export const OPERATOR = {
  name: NAME,
  rcNumber: RC,
  line: `Marque is operated by ${NAME}, a private company limited by shares incorporated in Nigeria (RC ${RC}).`,
  registeredOffice: `the address recorded for RC ${RC} on the Corporate Affairs Commission's public register (search.cac.gov.ng)`,
  legal: 'legal@marque.trade',
  security: 'security@marque.trade',
  support: 'support@marque.trade',
} as const

/** The full operator statement, for the terms and the privacy page. */
export function operatorLine(): string {
  return `${OPERATOR.line} Its registered office is ${OPERATOR.registeredOffice}. Legal notices: ${OPERATOR.legal}.`
}
