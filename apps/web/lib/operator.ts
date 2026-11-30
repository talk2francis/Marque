// Who operates Marque, for the terms of use and the due diligence response.
// Marque Labs Limited is being registered with the Corporate Affairs Commission (CAC) of Nigeria. Until the RC number is
// issued, rcNumber stays null and the terms show pendingLine, in the owner's approved words. Set it when approved.
export const OPERATOR = {
  name: 'Marque Labs Limited',
  registry: 'the Corporate Affairs Commission (CAC) of Nigeria',
  rcNumber: null as string | null,
  pendingLine: 'Marque is operated by its founder, OKAFOR FRANCIS CHUKWUNONSO, in Nigeria. An application to incorporate Marque Labs Limited, which will then operate Marque, was submitted to the Corporate Affairs Commission of Nigeria on 29 November 2026 and is pending; the company is not registered yet. Legal notices: legal@marque.trade.',
  registeredOffice: 'as recorded with the Corporate Affairs Commission',
  legal: 'legal@marque.trade',
  security: 'security@marque.trade',
  support: 'support@marque.trade',
} as const

/** The operator line for the terms: the pending line until there is an RC number, then the registered company. */
export function operatorLine(op: { name: string; registry: string; rcNumber: string | null; registeredOffice: string; legal: string; pendingLine: string } = OPERATOR): string {
  if (!op.rcNumber) return op.pendingLine
  return `The service is operated by ${op.name}, a company registered with ${op.registry}, RC ${op.rcNumber}, registered office ${op.registeredOffice}. Legal notices go to ${op.legal}.`
}
