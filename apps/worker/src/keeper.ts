/**
 * The keeper (P2-05, SPEC-COMMERCE 9). Every 5 min, for each Marque-bound job that is
 * delivered or disputed, read the job and its policy on chain and apply keeper-rule.ts:
 * - not disputed and past the review window: settle, which pays the agent;
 * - disputed: settle only when the reject quorum is reached, which refunds the buyer.
 *   Otherwise leave it, so the buyer can reclaim the payment once the job expires;
 * - anything that cannot be read: leave it until the next tick.
 * It also settles jobs hired outside Marque, but only undisputed ones done by our own agents.
 * Settle is permissionless and moves no keeper funds but gas. --dry-run sends nothing, writes
 * no status file, and lists what it would settle and skip.
 *
 * Gas: MegaFuel sponsors settle from this wallet (pm_isSponsorable, measured in P2-05).
 * A sponsorable settle is sent through MegaFuel at gas price 0; otherwise the keeper pays
 * from its own balance, and only while that balance is above KEEPER_MIN_BNB.
 * Caps: KEEPER_MAX_PER_HOUR (default 50). Status: the worker_status table, and status.json in KEEPER_DIR.
 */
import { writeFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { createPublicClient, createWalletClient, encodeFunctionData, fallback, formatEther, http, parseEther, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bsc, bscTestnet } from 'viem/chains'
import { db, closeDb, firstPartyWallets } from '@marque/db'
import { NETWORKS, evaluatorRouterAbi, loadKeystore, type ChainId } from '@marque/commerce'
import { decideOutsideSettle, decideSettle, readKeeperFacts } from './keeper-rule.js'

const DIR = process.env.KEEPER_DIR ?? '/root/.marque/keeper'
const CHAINS = (process.env.KEEPER_CHAINS ?? '56').split(',').map(Number) as ChainId[]
const TICK_MS = Number(process.env.KEEPER_TICK_MS ?? 300_000)
const MAX_PER_HOUR = Number(process.env.KEEPER_MAX_PER_HOUR ?? 50)
const MIN_BNB = parseEther(process.env.KEEPER_MIN_BNB ?? '0.0003')
const ONCE = process.argv.includes('--once')
const DRY = process.argv.includes('--dry-run')
const MEGAFUEL: Record<ChainId, string> = { 56: 'https://bsc-megafuel.nodereal.io/', 97: 'https://bsc-megafuel-testnet.nodereal.io/' }
const RPC: Record<ChainId, string[]> = {
  56: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io', 'https://bsc-rpc.publicnode.com'],
  97: ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545'],
}

const account = privateKeyToAccount(loadKeystore(DIR))
const sent: number[] = []
let stopping = false
// A stop ends the wait between ticks at once. A tick that is already running, with any settle in it, still finishes.
let wake = () => {}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { stopping = true; wake() })
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), worker: 'keeper', event, ...data }))
const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r() } })

function client(chainId: ChainId) {
  return createPublicClient({ chain: chainId === 56 ? bsc : bscTestnet, transport: fallback(RPC[chainId].map((u) => http(u, { timeout: 20_000, retryCount: 2 }))) })
}

async function rpc(url: string, method: string, params: unknown[]): Promise<{ result?: unknown; error?: { message: string } }> {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json() as Promise<{ result?: unknown; error?: { message: string } }>)
}

async function settle(chainId: ChainId, jobId: bigint): Promise<{ tx: Hex; sponsored: boolean }> {
  const pub = client(chainId)
  const router = NETWORKS[chainId].router
  const data = encodeFunctionData({ abi: evaluatorRouterAbi, functionName: 'settle', args: [jobId, '0x'] })
  const gas = (await pub.estimateGas({ account, to: router, data })) * 13n / 10n
  const nonce = await pub.getTransactionCount({ address: account.address, blockTag: 'pending' })
  const sp = await rpc(MEGAFUEL[chainId], 'pm_isSponsorable', [{ from: account.address, to: router, value: '0x0', data, gas: `0x${gas.toString(16)}` }]).catch(() => ({}))
  const sponsored = (sp as { result?: { sponsorable?: boolean } }).result?.sponsorable === true
  const chain = chainId === 56 ? bsc : bscTestnet
  if (sponsored) {
    const signed = await account.signTransaction({ chainId, to: router, data, gas, gasPrice: 0n, nonce, value: 0n, type: 'legacy' })
    const r = await rpc(MEGAFUEL[chainId], 'eth_sendRawTransaction', [signed])
    if (r.error) throw new Error(`megafuel: ${r.error.message}`)
    const tx = r.result as Hex
    await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000 })
    return { tx, sponsored: true }
  }
  const bal = await pub.getBalance({ address: account.address })
  if (bal < MIN_BNB) throw new Error(`not sponsored and balance ${formatEther(bal)} BNB is under the ${formatEther(MIN_BNB)} floor`)
  const w = createWalletClient({ account, chain, transport: http(RPC[chainId][0]) })
  const tx = await w.sendTransaction({ to: router, data, gas, nonce })
  await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000 })
  return { tx, sponsored: false }
}

const rowsOf = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Array<Record<string, unknown>>

async function tick(): Promise<Record<string, unknown>> {
  const summary: Record<string, unknown> = { at: new Date().toISOString(), keeper: account.address, chains: {} }
  const ours = firstPartyWallets()
  for (const chainId of CHAINS) {
    const pub = client(chainId)
    const bal = await pub.getBalance({ address: account.address }).catch(() => null)
    if (bal !== null && bal < MIN_BNB) log('balance_low', { chainId, balance: formatEther(bal), floor: formatEther(MIN_BNB) })
    const window = await pub.readContract({ address: NETWORKS[chainId].policy, abi: [{ type: 'function', name: 'disputeWindow', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }] as const, functionName: 'disputeWindow' })
    const jobs = rowsOf(await db().execute(sql`select job_id, intent_id is null as outside from commerce_job where chain_id = ${chainId} and state in ('SUBMITTED', 'DISPUTED')
      and ${ours.size ? sql`(intent_id is not null or lower(provider) in (${sql.join([...ours].map((w) => sql`${w}`), sql`, `)}))` : sql`intent_id is not null`}
      order by (intent_id is null), job_id::numeric limit 200`))
    const block = await pub.getBlock()
    const due: bigint[] = []
    const skipped: Array<Record<string, unknown>> = []
    for (const j of jobs) {
      const id = BigInt(String(j['job_id']))
      try {
        const facts = await readKeeperFacts(pub, NETWORKS[chainId], id, block)
        const d = j['outside'] === true ? decideOutsideSettle(facts, ours) : decideSettle(facts)
        if (d.action === 'settle') due.push(id)
        else skipped.push({ jobId: id.toString(), reason: d.reason })
      } catch (err) {
        skipped.push({ jobId: id.toString(), reason: 'read_failed', error: err instanceof Error ? err.message.slice(0, 160) : String(err) })
      }
    }
    const left = skipped.filter((x) => x['reason'] !== 'window_open' && x['reason'] !== 'not_submitted')
    if (left.length) log('left_alone', { chainId, jobs: left })
    const done: Array<Record<string, unknown>> = []
    for (const id of due) {
      const hourAgo = Date.now() - 3600_000
      while (sent.length && sent[0]! < hourAgo) sent.shift()
      if (sent.length >= MAX_PER_HOUR) { log('cap_reached', { chainId, perHour: MAX_PER_HOUR, waiting: due.length - done.length }); break }
      if (DRY) { done.push({ jobId: id.toString(), dryRun: true }); continue }
      try {
        const r = await settle(chainId, id)
        sent.push(Date.now())
        done.push({ jobId: id.toString(), ...r })
        log('settled', { chainId, jobId: id.toString(), ...r })
      } catch (err) {
        log('settle_error', { chainId, jobId: id.toString(), error: err instanceof Error ? err.message.slice(0, 200) : String(err) })
      }
    }
    ;(summary.chains as Record<string, unknown>)[chainId] = { balanceBnb: bal === null ? null : formatEther(bal), floorBnb: formatEther(MIN_BNB), disputeWindowSeconds: Number(window), submittedBound: jobs.length, due: due.length, skipped, settled: done }
  }
  summary['settlesLastHour'] = sent.length
  summary['capPerHour'] = MAX_PER_HOUR
  if (!DRY) try { writeFileSync(`${DIR}/status.json`, JSON.stringify(summary, null, 2)) } catch { /* status is best effort */ }
  // The status page reads this row, because the keeper may run on another server.
  if (!DRY) await db().execute(sql`insert into worker_status (worker, status, at) values ('keeper', ${JSON.stringify(summary)}::jsonb, now())
    on conflict (worker) do update set status = excluded.status, at = excluded.at`).catch(() => undefined)
  return summary
}

async function main(): Promise<void> {
  log('start', { keeper: account.address, chains: CHAINS, tickMs: TICK_MS, maxPerHour: MAX_PER_HOUR, minBnb: formatEther(MIN_BNB), dryRun: DRY })
  do {
    try { const s = await tick(); log('tick', { chains: s['chains'] }) } catch (err) { log('tick_error', { error: err instanceof Error ? err.message.slice(0, 300) : String(err) }) }
    if (!ONCE && !stopping) await sleep(TICK_MS)
  } while (!ONCE && !stopping)
  await closeDb()
}

main().catch((err) => { console.error(err); process.exit(1) })
