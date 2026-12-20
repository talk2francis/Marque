import { BRAND } from '@marque/ui'
import { publicClient } from '@marque/chain'
import { cachedProjection } from '@marque/db'
import { priceInUsdt, BSC_ADDRESSES } from '@marque/positions'
import { SiteHeader, SiteFooter } from '../_components/SiteHeader'
import { gasCosts } from '../../lib/gas-costs'
import { proofProjection, weeklyOutside } from '../../lib/proof'
import { HONEST_LIMITS } from '../../lib/honest-limits'
import styles from './adopt.module.css'
import { Capacity } from '../_components/Capacity'
import { OPERATOR } from '../../lib/operator'
import { CapacityHeadline } from '../_components/CapacityHeadline'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: `Running Marque · ${BRAND.name}`,
  description: 'What it costs to run Marque, how to run it from zero, every key and what it can do, what happens when it breaks, the figure BNB Chain can report, and what is not true yet.',
}

const bnbUsd = () => cachedProjection('adopt:bnb', async () => {
  const c = publicClient()
  return priceInUsdt(c, BSC_ADDRESSES.wbnb as `0x${string}`, 18, await c.getBlockNumber())
}, { freshMs: 60_000, timeoutMs: 6_000 }).then((p) => p.value).catch(() => null)

const n = (v: number | null, dp = 0) => (v === null ? 'not measured' : v.toLocaleString('en-US', { maximumFractionDigits: dp }))

// Public addresses only (2 Nov). Every one is also in config/team-wallets.json, which keeps team activity out of every count.
const KEY_ADDRESSES: Record<string, Array<[string, string]>> = {
  'Six reference seller keys (Bound, Lattice, Sluicegate, Keel, Redcell, Tidemark)': [
    ['Bound', '0x9836825c48713Acc7fC27E2E1674e96ea56F7e4F'], ['Lattice', '0xA6E73F468CdA31f95f7Ca33068AB39D5B6A73656'],
    ['Sluicegate', '0x2BC3621625387385804A674AFF9794E3151115ab'], ['Keel', '0x8BBBcAEB2DB5CC7483541BcF49b44c0ce9b10Cbb'],
    ['Redcell', '0x9848D619D26ec15Ee3d553D30aaaE2dF31ba9e0c'], ['Tidemark', '0x477141aF409Cc0d7f03084C4aD3Bd647d8517273'],
  ],
  'Keeper key': [['Keeper', '0x8c97dE21658c0831DBA8431153e56d8aD0ee05F8']],
  'Testnet operator key': [['Operator', '0x9598AB46aAB33389C2e9Ffe0511effD330f67F9B']],
  'Mainnet deployer key': [['Deployer', '0x2e010AaDFdFEbC2AdFCAFA5F83e9687ffA47C573']],
}

// The monthly cost, item by item, in US dollars (27 Nov; server prices from the founder on 20 Dec 2026): the operator's own figures from its invoices and plans, not
// measurements; a zero is shown only where the service is free by its own terms or on a free plan.
// A null amount is an item whose invoice figure has not been entered yet: shown as such and left out of the total.
const COSTS: Array<[string, string | null, string]> = [
  ['Web Server 01: the production server since 8 Dec 2026 (8 vCPU, 24 GB RAM, 290 GB disk) running the site and services ($19.20 the first month, including setup)', '16.80', "The operator's hosting invoice"],
  ['The previous public VPS (6 vCPU, 11 GiB RAM, 193 GB disk), the site until 8 Dec 2026 and now kept for history and evidence ($12 the first month)', '8.50', "The operator's hosting invoice"],
  ['Server 02: a second VPS (4 vCPU, 8 GB RAM) bought 27 Nov 2026 to hold signing keys apart from the web stack ($9 the first month, including a $2.40 setup fee)', '6.60', "The operator's hosting invoice"],
  ['Domain marque.trade (about $6 a year)', '0.50', "The operator's registrar invoice, spread over 12 months"],
  ['Public BSC RPC endpoints (reads and writes)', '0', 'Public endpoints, no key or plan'],
  ['NodeReal key (transfer history; MegaFuel gas sponsorship for settles)', '31.00', "The plan on the operator's account"],
  ['Archive RPC (replaying historical benchmarks only)', '0', "A free plan on the operator's account"],
  ['Encrypted offsite backup (Google Drive, 100 GB; 2,950 naira a month)', '2.00', "The operator's storage plan, converted at about $2"],
  ['Business email (Zoho Mail for marque.trade; about 10,000 naira a year)', '0.57', "The operator's plan, about $6.80 a year spread over 12 months"],
  ['Source and CI (public GitHub repository, Actions)', '0', 'Free for public repositories'],
  ['Health alerts (Telegram bot)', '0', 'The Telegram Bot API is free'],
]

const costTotal = COSTS.reduce((n, [, a]) => n + (a === null ? 0 : Number(a)), 0)
const costsMissing = COSTS.filter(([, a]) => a === null).length

const KEYS: Array<[string, string, string, string]> = [
  ['Buyers’ keys', 'In the buyer’s own wallet, or made on the buyer’s device from a passkey (Marque Pass)', 'Sign the buyer’s own hires and ratings', 'Marque never receives, stores or uses one. No server route accepts a user key.'],
  ['Six reference seller keys (Bound, Lattice, Sluicegate, Keel, Redcell, Tidemark)', 'An encrypted BNB Agent Studio keystore per agent on the server, unlocked by a password in a 0600 file', 'Sign each agent’s own price quotes and submit its own deliveries; receive its own payments', 'Cannot touch buyers’ funds, approvals or escrowed payments; cannot act for any other agent.'],
  ['Keeper key', 'An encrypted keystore on the server', 'Settle jobs whose review window has ended (router settle), capped at 50 an hour', 'Cannot move escrowed funds anywhere but where the escrow sends them.'],
  ['Testnet operator key', 'The server’s secrets file (0600)', 'BSC testnet only: anchor receipts, the charter sandbox, fund team test wallets with test BNB', 'Holds no mainnet value.'],
  ['Mainnet deployer key', 'Kept by the operator, out of the running services', 'Signed the PancakeSwap proof run', 'Sign anything from the running services: none of them loads it.'],
  ['Server secrets', 'The secrets file: API keys for indexing, RPC and the claim and capability HMAC secrets', 'Read data; sign short-lived claim and capability tokens', 'None of them can sign a chain transaction.'],
]

const INCIDENTS: Array<[string, string]> = [
  ['7 Sep 2026', 'The server was compromised and reprovisioned. The database was restored from its dump; seller keystores were not in the recovery bundle, so the reference agents got fresh wallets and identities.'],
  ['20 Oct 2026', 'A builder-service safety repair left agents unable to renew their A2A callability. Repaired with an explicit, consented validator.'],
  ['22 Oct 2026', 'The status table grew to a 6.6 MB response and health checks timed out. Replaced with five explicit checkpoints, no data dropped.'],
  ['26 Oct 2026', 'Job 57066 showed "Not checked": its task lived only on the staging stack. Checks now read the task from the job on chain and keep decided results.'],
  ['26 Oct 2026', 'The whole-catalog read slowed past its 8 s limit as the registry grew, and two deploys refused to switch (the live site was never touched). The read now takes candidates first, with a longer background budget and a warm start.'],
]

export default async function AdoptPage() {
  const [gas, usd, proof] = await Promise.all([gasCosts().then((p) => p.value).catch(() => null), bnbUsd(), proofProjection().then((p) => p.value).catch(() => null)])
  const weeks = proof ? weeklyOutside(proof.rows) : []
  return (
    <>
      <SiteHeader active="proof" />
      <main className={styles.page}>
        <header className={styles.head}>
          <span className={styles.kicker}>For BNB Chain</span>
          <h1 className="t-display">Running <em>Marque.</em></h1>
          <p className={styles.lede}>What it costs, how to run it from nothing, every key and what it can do, what happens when it breaks, and what is not true yet. Every figure is measured, with its source.</p>
          <CapacityHeadline />
        </header>

        <section className={styles.sec} aria-labelledby="cost">
          <h2 id="cost">1. Monthly running cost</h2>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Item</th><th>Per month</th><th>Source</th></tr></thead>
              <tbody>{COSTS.map(([item, amount, source]) => <tr key={item}><td>{item}</td><td>{amount === null ? 'Not entered yet' : amount === '0' ? '$0' : `$${amount}`}</td><td>{source}</td></tr>)}</tbody>
              <tfoot><tr><td>Total</td><td>${costTotal.toFixed(2)}</td><td>About ${(costTotal * 12).toFixed(0)} a year, before any change of plan or traffic{costsMissing ? `, and without ${costsMissing} item${costsMissing === 1 ? '' : 's'} not entered yet` : ''}.</td></tr></tfoot>
            </table>
          </div>
          <dl className={styles.facts}>
            <div><dt>Server</dt><dd>The production server since 8 Dec 2026: 8 vCPU, 24 GB RAM, 290 GB disk (37% used), read 20 Dec 2026. It runs the site, the indexer, probes, quotes, the keeper, the six reference sellers, the MCP server, Postgres and Redis. An in-memory edge cache in front of the web workers answers repeat public reads, so a page is rendered once and then served to everyone reading it. A second server holds the signing keys apart from the web stack.</dd></div>
            <div><dt>Capacity</dt><dd>Measured on this server from an external runner with the unchanged November workload, failures included: the latest result is at the top of this page and every run is listed at the end.</dd></div>
            <div><dt>RPC</dt><dd>Pooled public BSC endpoints for reads and writes; a NodeReal key for transfer history; an archive endpoint used only to replay historical benchmarks.</dd></div>
            <div><dt>Storage</dt><dd>Read 6 Nov 2026, 05:58 UTC: PostgreSQL reported 8,736,054,295 bytes for the database; local backups occupied 10,912,378,397 bytes. Nightly dumps also have an encrypted offsite copy.</dd></div>
            <div><dt>Network fees per hire</dt><dd>{gas && gas.hireBnbMedian !== null ? <>Median {n(gas.hireBnbMedian, 7)} BNB{usd ? ` (about $${(gas.hireBnbMedian * usd).toFixed(3)})` : ''}, {n(gas.hireGasMedian)} gas over {n(gas.hireTxsMedian)} buyer transactions, paid by the buyer. Measured from {gas.hires} mainnet hires&apos; receipts.</> : 'Not measured just now.'}</dd></div>
            <div><dt>Network fees per settlement</dt><dd>{gas && gas.settleGasMedian !== null ? <>Median {n(gas.settleGasMedian)} gas; {gas.sponsoredSettlements} of {gas.settlements} settlements paid 0 BNB (a sponsored gas price). Measured from receipts.</> : 'Not measured just now.'}</dd></div>
          </dl>
          {gas ? <p className={styles.note}>Receipts read {new Date(gas.measuredAt).toISOString().slice(0, 16).replace('T', ' ')} UTC{usd ? `; BNB at ${usd.toFixed(2)} USDT from the PancakeSwap V3 pool` : ''}.</p> : null}
        </section>

        <section className={styles.sec} aria-labelledby="zero">
          <h2 id="zero">2. Running from zero</h2>
          <p>On an Ubuntu server with Node 22, pnpm, PostgreSQL 16, Redis, Caddy and PM2 installed. These are the commands the production server runs; a rehearsal on a clean server has not been recorded yet.</p>
          <pre className={styles.code} tabIndex={0}>{[
            'git clone https://github.com/talk2francis/Marque /root/marque && cd /root/marque',
            'pnpm install --frozen-lockfile',
            'sudo -u postgres createuser marque && sudo -u postgres createdb -O marque marque',
            '# write /root/.marque/secrets.env (0600): the variables listed in AGENTS.md "Env registry"',
            'set -a && . /root/.marque/secrets.env && set +a',
            'pnpm db:migrate',
            'pm2 start ecosystem.config.cjs && pm2 save',
            'bash scripts/deploy-web.sh   # builds, starts a slot, health-checks, switches Caddy',
          ].join('\n')}</pre>
          <p>The indexer rebuilds every agent and job from BSC from cursor zero. Probes, test results and run records are first-party measurements and come only from backup.</p>
        </section>

        <section className={styles.sec} aria-labelledby="keys">
          <h2 id="keys">3. Keys</h2>
          <p>User keys held by Marque: none.</p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Key</th><th>Where it lives</th><th>What it can do</th><th>What it cannot</th><th>Public address</th></tr></thead>
              <tbody>{KEYS.map(([k, w, can, cannot]) => <tr key={k}><td>{k}</td><td>{w}</td><td>{can}</td><td>{cannot}</td><td>{KEY_ADDRESSES[k]?.map(([label, a]) => <span key={a} className={styles.addr}>{label}: <a className="mono" href={`https://bscscan.com/address/${a}`} target="_blank" rel="noreferrer">{a.slice(0, 6)}…{a.slice(-4)}</a></span>) ?? 'none'}</td></tr>)}</tbody>
            </table>
          </div>
        </section>

        <section className={styles.sec} aria-labelledby="breaks">
          <h2 id="breaks">4. When it breaks</h2>
          <ul>
            <li>Alerts go to Telegram from a worker that checks, every minute: indexer lag, the reference sellers&apos; quotes and memory, hireable supply per category, the 5xx rate, the keeper&apos;s gas balance, disk, restart loops, paid jobs stuck without a notice, and every number on the 90-second walkthrough. Open incidents show on <a href="/status">/status</a>.</li>
            <li>Rollback is one command: <code>bash scripts/deploy-web.sh --rollback</code>. A deploy that fails its health checks never switches traffic.</li>
          </ul>
          <ol className={styles.incidents}>{INCIDENTS.map(([d, t]) => <li key={d + t}><b>{d}</b> {t}</li>)}</ol>
        </section>

        <section className={styles.sec} aria-labelledby="metric">
          <h2 id="metric">5. The figure BNB Chain can report</h2>
          <p>Outside buyers&apos; completed jobs per week and network, from <a href="/api/v1/proof">/api/v1/proof</a>. Outside means not in Marque&apos;s published team list; it does not prove the buyer is unrelated.</p>
          {weeks.length ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead><tr><th>Week starting (UTC)</th><th>BSC mainnet</th><th>BSC testnet</th></tr></thead>
                <tbody>{weeks.map((w) => <tr key={w.week}><td>{w.week}</td><td>{w['56']}</td><td>{w['97']}</td></tr>)}</tbody>
              </table>
            </div>
          ) : <p className={styles.note}>{proof ? 'No outside buyer has completed a job yet.' : 'The table could not be read just now.'}</p>}
        </section>

        <section className={styles.sec} aria-labelledby="standards">
          <h2 id="standards">6. Standards others can use</h2>
          <ul>
            <li><a href="/standard">The Marque Conformance Standard</a>: one-right-answer tests generated from the test code, with public cases at <a href="/api/v1/conformance/cases?test=MCS-HF-1">/api/v1/conformance/cases</a>.</li>
            <li><a href="/docs/attribution">The attribution convention</a>: how a job names the marketplace it came through, readable by every marketplace.</li>
            <li><a href="/docs/mcp">The MCP server</a>: read-and-plan tools for AI assistants, holding no keys.</li>
            <li>Acceptance criteria in the job terms: plain-words criteria from the Standard&apos;s tolerances, signed by sellers on the BNB Agent Studio SDK, and replayable with <code>pnpm marque verify-terms 56:&lt;job&gt;</code>.</li>
          </ul>
        </section>

        <section className={styles.sec} aria-labelledby="team">
          <h2 id="team">7. Brand and team</h2>
          <p>{BRAND.name} at marque.trade, @marquetrade on X. Built by its founder, Francis (GitHub talk2francis). {OPERATOR.line} The code is public: <a href="https://github.com/talk2francis/Marque">github.com/talk2francis/Marque</a>.</p>
        </section>

        <section className={styles.sec} aria-labelledby="limits">
          <h2 id="limits">8. What is not true yet</h2>
          <ul>{HONEST_LIMITS.map((l) => <li key={l}>{l}</li>)}</ul>
        </section>
        <Capacity />
      </main>
      <SiteFooter />
    </>
  )
}
