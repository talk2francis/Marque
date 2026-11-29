// Who operates Marque, for the terms of use and the due diligence response.
// Marque Labs Limited is being registered with the Corporate Affairs Commission (CAC) of Nigeria. Until the RC number is
// issued, rcNumber stays null and the terms show only the contact addresses; set it when the registration is approved.
export const OPERATOR = {
  name: 'Marque Labs Limited',
  registry: 'the Corporate Affairs Commission (CAC) of Nigeria',
  rcNumber: null as string | null,
  registeredOffice: 'as recorded with the Corporate Affairs Commission',
  legal: 'legal@marque.trade',
  security: 'security@marque.trade',
  support: 'support@marque.trade',
} as const

/** The operator sentence for the terms, or null while the registration is pending. */
export function operatorLine(op: { name: string; registry: string; rcNumber: string | null; registeredOffice: string; legal: string } = OPERATOR): string | null {
  if (!op.rcNumber) return null
  return `The service is operated by ${op.name}, a company registered with ${op.registry}, RC ${op.rcNumber}, registered office ${op.registeredOffice}. Legal notices go to ${op.legal}.`
}
