import { termsOf } from '@marque/commerce/terms'
import type { MarketRow } from '../register/market-model'
import { agentHref } from '../register/horizon-rows'
import type { AgentCategory } from './readout'

/**
 * The agents for each next step (UI pack 4.7): in a category, the hireable agents with a live price on BSC mainnet,
 * most escrow-paid jobs first, outside builders before Marque reference agents when equal, then the marketplace's
 * own order. Pure; the page reads the rows on the server and passes the picks down.
 */
export const STEP_CATEGORIES: readonly AgentCategory[] = ['health_factor', 'yield', 'rebalancing', 'grid'] as const

export interface StepAgent {
  agentId: string
  name: string
  href: string
  imageUrl: string | null
  reference: boolean
  category: string | null
  /** The registry's own description (CLAIMED), one line, or null. */
  blurb: string | null
  /** The price as the server read it; the browser re-reads it and drops it once the quote lapses. */
  priceLabel: string
  commerce: MarketRow['commerce']
}

export type StepAgents = Partial<Record<AgentCategory, StepAgent[]>>

export function pickAgents(rows: readonly MarketRow[], now = Date.now(), max = 2): StepAgent[] {
  const live = rows
    .map((r, i) => ({ r, i, t: termsOf(r.commerce, now) }))
    .filter(({ t }) => t.state === 'fresh' && t.chainId === 56 && t.priceLabel !== null)
  const seen = new Set<string>()
  return live
    .sort((a, b) => (b.r.commerce.deliveredJobs ?? 0) - (a.r.commerce.deliveredJobs ?? 0) || Number(a.r.isReference) - Number(b.r.isReference) || a.i - b.i)
    .filter(({ r }) => (seen.has(r.agentId) ? false : (seen.add(r.agentId), true)))
    .slice(0, max)
    .map(({ r, t }) => ({
      agentId: r.agentId,
      name: r.name,
      href: agentHref(r.agentId),
      imageUrl: r.identity.imageUrl,
      reference: r.isReference,
      category: r.category,
      blurb: oneLine(r.identity.description),
      priceLabel: t.priceLabel!,
      commerce: r.commerce,
    }))
}

function oneLine(s: string | null): string | null {
  if (!s) return null
  const t = s.replace(/\s+/g, ' ').trim()
  if (!t) return null
  return t.length > 90 ? `${t.slice(0, 89).trimEnd()}...` : t
}
