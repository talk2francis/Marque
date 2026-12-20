import { DUST_USD, LOAN_LINE, POSITION_SAMPLES } from '@marque/positions'
import { SiteHeader, SiteFooter } from '../_components/SiteHeader'
import { Desk } from '../desk/Desk'
import { CHARTERS_PAUSED } from '../../lib/charters-pause'
import { marketplaceAgentsCached } from '../../lib/market-cache'
import type { MarketRow } from '../register/market-model'
import { STEP_CATEGORIES, pickAgents, type StepAgents } from './agents'
import styles from './positions.module.css'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const metadata = {
  title: 'Positions',
  description:
    'Paste any BNB Chain address and read what it holds from chain: PancakeSwap v3 ranges, a Venus loan and idle capital, each with its block, what needs doing and what a BNB move would do. No wallet.',
}

const DEMO = process.env['DEMO_ADDRESS'] ?? '0x60AA3AEE06E2345A17E4d4B12c53E046F4F63CAf'
/** The agents read must never hold the page: past this, the steps show without agents. */
const AGENTS_DEADLINE_MS = 4_000

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, () => { clearTimeout(t); resolve(null) })
  })
}

/** The best hireable agents with a live price per step category, through the marketplace's projection cache. */
async function stepAgents(): Promise<StepAgents> {
  const now = Date.now()
  const entries = await Promise.all(STEP_CATEGORIES.map(async (category) => {
    const r = await withDeadline(marketplaceAgentsCached({
      category, search: null, liveNow: false, warranted: false, thirdPartyOnly: false, hireableOnly: false,
      includeUnclassified: false, hasPrice: false, iface: null, tab: 'ready', firstPartyOnly: false, network: null,
      lane: 'mainnet', failed: 'group', token: null, maxPrice: null, minRating: null, sort: 'best', limit: 24, offset: 0,
    }), AGENTS_DEADLINE_MS)
    return [category, r ? pickAgents(r.rows as unknown as MarketRow[], now) : []] as const
  }))
  return Object.fromEntries(entries)
}

export default async function PositionsPage({ searchParams }: { searchParams: Promise<{ addr?: string }> }) {
  const { addr } = await searchParams
  const address = addr && /^0x[a-fA-F0-9]{40}$/.test(addr) ? addr : DEMO
  const agents = await stepAgents()

  return (
    <>
      <SiteHeader active="positions" />
      <main className={styles.page}>
        <section className={styles.head} aria-labelledby="positions-h">
          <h1 id="positions-h" className={styles.h1}>Read what an address holds.</h1>
          <p className={styles.sub}>
            Every number is read from BNB Chain when you load it, with its block. No wallet needed: nothing is connected
            and nothing is signed.
          </p>
        </section>
        <Desk
          initialAddress={address}
          agents={agents}
          line={LOAN_LINE}
          dustUsd={DUST_USD}
          chartersPaused={CHARTERS_PAUSED}
          samples={POSITION_SAMPLES.map((x) => ({ label: x.label, addr: x.addr }))}
        />
      </main>
      <SiteFooter />
    </>
  )
}
