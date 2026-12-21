/**
 * The health a Venus loan is shown with in the browser (MCS-HF-2, 21 Dec 2026): Venus's liquidation line (each market's
 * liquidation threshold for this account, VAI as debt) when the positions API confirmed it against the Comptroller's
 * getAccountLiquidity; otherwise the borrow-limit ratio on collateral factors (`healthFactor`), named as such so it is
 * never presented as the liquidation line. Same rule as `venusHealth` in @marque/positions, on the API's JSON.
 */
export type LoanBasis = 'liquidation' | 'borrow-limit'

export interface LoanHealthInput {
  healthFactor?: number | null
  liquidation?: { health?: number | null; agrees?: boolean } | null
}

export function loanHealth(v: LoanHealthInput | null | undefined): { health: number | null; basis: LoanBasis } {
  const l = v?.liquidation
  if (l && l.agrees === true) return { health: typeof l.health === 'number' && Number.isFinite(l.health) ? l.health : null, basis: 'liquidation' }
  const hf = v?.healthFactor
  return { health: typeof hf === 'number' && Number.isFinite(hf) ? hf : null, basis: 'borrow-limit' }
}
