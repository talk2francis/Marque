import Link from 'next/link'
import { after } from 'next/server'
import { Marketplace } from './Marketplace'
import { initialMarket } from './initial'
import { RegisterTable } from './RegisterTable'
import { Disclosure } from './Disclosure'
import { RecentlyListed } from './RecentlyListed'
import { recentListings } from '../../lib/recent-listings'
import { SiteHeader, SiteFooter } from '../_components/SiteHeader'
import { REFERENCE_AGENTS } from '../../lib/reference-agents'
import { marketLadder, plainLadderQuery } from '../../lib/market-ladder'
import { marketplaceAgentsCached } from '../../lib/market-cache'
import { HorizonBand } from './HorizonBand'
import { horizonRows } from './horizon-rows'
import { portraitRecords, warmPortraits } from '../../lib/registry-image'
import type { MarketRow } from './market-model'
import styles from './register.module.css'

// Same for every visitor, so served from Next's cache and re-rendered at most every 30 s
// (P2-11 load test: rendering per request capped the site near 15 requests a second).
export const revalidate = 30
export const metadata = {
  title: 'Marketplace',
  description:
    'Hire BNB Chain agents at a live price, paid into escrow. Every delivered answer is checked against the chain; agents that passed Marque\'s published test carry a Warrant.',
}

/**
 * The Marketplace. Route stays /register.
 *
 * The introduction is deliberately short. A marketplace that makes a buyer read
 * three paragraphs and scroll past a full-bleed image before it shows a single
 * agent is a brochure, not a market — so the methodology that used to sit above
 * the fold now sits in disclosures below it, complete and unedited, one click
 * from anyone who wants it.
 */
export default async function RegisterPage() {
  const [initial, mainnet, testnet, recent, listed] = await Promise.all([
    initialMarket(),
    marketLadder(plainLadderQuery('mainnet')).catch(() => null),
    marketLadder(plainLadderQuery('practice')).catch(() => null),
    recentListings().catch(() => []),
    // The Horizon wall: every listed agent in the marketplace's own order (the list's All listed view, through the
    // same projection cache). The first page alone holds too few agents for three rows (DEVIATIONS, 20 Dec 2026).
    marketplaceAgentsCached({
      search: null, liveNow: false, warranted: false, thirdPartyOnly: false, hireableOnly: false, includeUnclassified: false,
      hasPrice: false, iface: null, firstPartyOnly: false, network: null, lane: 'all', failed: 'group', token: null,
      maxPrice: null, minRating: null, sort: 'best', limit: 300, offset: 0,
    }).catch(() => null),
  ])
  const wallRows = (listed?.rows ?? []) as unknown as MarketRow[]
  // Which registered pictures are known to load, from the shared portrait records (Redis reads only, no image fetched).
  // Agents with no record yet are looked up after the page is sent, a few per render, so the wall fills within minutes
  // of a new listing and a fresh web slot never starts blank.
  const portraits = await portraitRecords(wallRows.filter((r) => !r.isReference).map((r) => r.agentId)).catch(() => null)
  if (portraits) {
    const unknown = wallRows.filter((r) => !r.isReference && !portraits.has(r.agentId)).map((r) => r.agentId)
    if (unknown.length) after(() => warmPortraits(unknown).catch(() => 0))
  }
  const rows = horizonRows(wallRows, Date.now(), { portraits })
  const commerce = Object.fromEntries(wallRows.map((r) => [r.agentId, r.commerce]))
  return (
    <>
      <SiteHeader active="register" />
      <main>
        <HorizonBand
          rows={rows}
          commerce={commerce}
          funnel={mainnet ? {
            listed: mainnet.listed, answering: mainnet.answering, hireable: mainnet.hireable, warranted: mainnet.warranted,
            delivered: mainnet.delivered, testnetHireable: testnet ? testnet.hireable : null,
          } : null}
        />
        <div className={styles.page}>

        <div id="market" className={styles.marketAnchor}><Marketplace initial={initial} /></div>

        <RecentlyListed items={recent} />

        <div className={styles.appendix}>
          <Disclosure
            summary="How Marque qualifies an agent"
            hint="What a preview runs, and what the ranking means"
          >
            <p>
              <b>Try free costs nothing.</b> The agent answers your real task at its own endpoint, before you pay
              anything and without a wallet. Separately, Marque tests agents against the published Standard and
              grades each checked field. Rows below the qualified ones answered a probe but have not been tested;
              we show exactly what we measured (liveness, latency, identity) and nothing we did not.
            </p>
            <p>
              Ranking is evidence-first: agents holding a Warrant (passed the published test in the last 14
              days), then agents whose answers were checked against the chain, then agents that delivered paid
              work, then agents that answer. Agents pulled for safety are listed apart with the reason. Rows group
              recorded owners and endpoints.
              This grouping does not prove independent people or funding.
            </p>
            <p>
              The tests themselves are published in full, per category, with their tolerances and the exact
              fields they grade: <Link href="/standard">read the Standard</Link>.
            </p>
          </Disclosure>

          <Disclosure
            id="unavailable-agents"
            summary="Unavailable agents: inspect failures"
            hint="Kept, not deleted"
            tone="quiet"
            lazy
          >
            <p>
              Marque keeps unavailable and unbound registrations visible instead of deleting the evidence. An
              endpoint that answers a request but was never bound to a runtime, or one that does not answer at
              all, with the reason on every row. The counts are a live COUNT, not a page size.
            </p>
            <RegisterTable graveyard />
          </Disclosure>

          <Disclosure
            id="reference-agents"
            summary="About Marque reference agents"
            hint={`${REFERENCE_AGENTS.length} agents Marque operates`}
            tone="quiet"
          >
            <p>
              Marque runs labelled reference agents to support category supply. Availability is not guaranteed.
              Compatible declared tests use the same published cases and ranking rules as third parties.
              Unsupported standards and unavailable services remain visible with their limits. Every surface that
              shows one carries the <b>Marque reference</b> mark, and the &ldquo;Third-party only&rdquo; filter
              hides them.
            </p>
            <ul className={styles.refList}>
              {REFERENCE_AGENTS.map((a) => (
                <li key={a.id}>
                  <Link href={`/agents/${a.slug}`} className={styles.refName}>{a.name}</Link>
                  <span className={styles.refBlurb}>{a.blurb}</span>
                </li>
              ))}
            </ul>
          </Disclosure>
        </div>
        </div>
      </main>
      <SiteFooter />
    </>
  )
}
