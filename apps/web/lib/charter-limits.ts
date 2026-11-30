import type { CharterKind } from '@marque/charters/client'

/**
 * Beta limits until an independent audit is complete (owner-approved; wording updated 30 Nov 2026: no audit has started). Interface only: the contracts
 * and every exit are unchanged, and a Charter granted directly on chain is not limited by this file.
 *
 * Amounts are whole stablecoin units. Every Charter market today is a stablecoin (USDT, USDC, FDUSD; Grid Band's buy
 * side is USDT or USDC), so a unit is treated as one US dollar.
 */
export const BETA_CAPS: Readonly<Record<Exclude<CharterKind, 'range'>, number>> = { loan: 50, yield: 100, grid: 50 }
export const WALLET_CAP_USD = 200
export const RANGE_NEW_GRANTS = false
export const BETA_NOTE = 'Until an independent audit is complete, new Charters are limited in the Marque interface. This is not an on-chain pause; the contracts and your exits are unchanged.'

const NAME: Record<CharterKind, string> = { loan: 'Loan Guard', yield: 'Yield Sweep', grid: 'Grid Band', range: 'Range Keeper' }
const WHAT: Record<Exclude<CharterKind, 'range'>, string> = { loan: 'budget', yield: 'lifetime supply', grid: 'buy cap' }

/** What an armed Charter can still spend from its owner's wallet over its life, in dollars (its lifetime cap). */
export function exposureOf(c: { kind: CharterKind; params: Record<string, unknown> }, decimals = 18): number {
  const p = ((c.params['p'] ?? c.params) as Record<string, unknown>)
  const raw = c.kind === 'loan' ? p['budget'] : c.kind === 'yield' ? p['supplyCap'] : c.kind === 'grid' ? p['buyCap'] : null
  const tip = c.kind === 'range' ? 0n : big(c.params['tipBudget'])
  const v = big(raw) + tip
  return Number(v) / 10 ** decimals
}
function big(x: unknown): bigint {
  try { return typeof x === 'bigint' ? x : typeof x === 'string' || typeof x === 'number' ? BigInt(x) : 0n } catch { return 0n }
}

/**
 * Why this grant is refused by the beta limits, in plain words, or null when it is within them. `amount` is the new
 * Charter's lifetime spend (budget plus tips, supply cap, or buy cap) and `armed` what the wallet's armed Charters on the
 * same network can already spend.
 */
export function betaRefusal(kind: CharterKind, amount: number, armed: number): string | null {
  if (kind === 'range') return RANGE_NEW_GRANTS ? null : 'Until an independent audit is complete, new Range Keeper Charters are paused in the Marque interface. Existing ones keep working, and end() and release() stay available.'
  const cap = BETA_CAPS[kind]
  if (amount > cap) return `Until an independent audit is complete, a new ${NAME[kind]} can have a ${WHAT[kind]} of at most ${cap} (this one is ${round(amount)}). Lower it to continue.`
  if (armed + amount > WALLET_CAP_USD) return `Until an independent audit is complete, one wallet's armed Charters can spend at most $${WALLET_CAP_USD} in total. Yours can already spend about $${round(armed)}, so this one can be at most $${round(Math.max(0, WALLET_CAP_USD - armed))}. End a Charter or lower this one.`
  return null
}
const round = (n: number) => (Math.round(n * 100) / 100).toString()
