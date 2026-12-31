/**
 * charters-keys: the only process that loads agent admin keys (03_DECISIONS S11). One pass, then exit; PM2 runs
 * it again a minute after exit. A pass with nothing to grant or revoke exits before any key is unlocked. It grants each armed charter its agent's Altana session (scoped to act() on that charter,
 * expiring with it, registered on KeyStore) and revokes sessions of charters that ended or expired, verifying both
 * on chain. The long-running worker only ever holds session keys, derived from the master.
 *
 *   CHARTERS_CHAINS=56,97   CHARTERS_ALTANA_KINDS=loan,grid,range   --dry-run
 *   CHARTERS_ACT_ONLY=none|0xabc…   required: the only Charters whose sessions this pass may grant or revoke
 *   CHARTERS_KEYS_EXPECT=grant      optional: this pass is meant to grant exactly the CHARTERS_ACT_ONLY Charters
 *   --dry-run                       secret-free preview: the queues read only; no master, no keystore, no relay, no
 *                                   write (idle included); CHARTERS_DATABASE_URL must be in its environment
 *
 * Expected-grant mode refuses, from the key-free queue read and before any key, relay call or write, anything but a
 * first grant of exactly the allowlisted Charters on chain 97 (no v1 work, no revocation, no retry of an earlier
 * attempt). Its grants allow no fallback registration and no retry: an unverified or ambiguous answer holds the row.
 *
 * Only the admin keys the pass's own queues need are unlocked and registered with the relay: the watcher (Keel) only
 * for v1 work, and for v2 each queued row's kind agent. A Range-only pass therefore unlocks Bound and nothing else.
 *
 * Exit status is the outcome, not the process: 0 only when every grant and revoke it attempted is verified on chain
 * (or there was nothing to do); 2 when any grant or revoke failed or a chain could not be worked. The 11 Dec pass
 * exited 0 with all three grants failed (deferred finding 1), so a systemd PASS no longer hides a failed grant.
 * Every pass, idle included, ends with one keys_outcome line. With CHARTERS_KEYS_EXPECT=grant an idle pass, a dry run
 * or a pass that granted anything other than exactly the allowlisted Charters exits 3 (keys-outcome.ts exitCodeFor).
 *
 * The operator lock (charters/operator-lock.ts): every pass that is not a dry run takes it before it reads a
 * reconciliation record or a queue, and holds it to the end: preflight, keystores, relay wallets, claims, relay calls,
 * KeyStore checks, status. If another procedure holds it the pass does nothing and exits 4. Holding it, the pass first
 * marks 'held' any v2 row of a Charter in its CHARTERS_ACT_ONLY scope left 'granting' by a pass that ended mid-grant
 * (rows outside its scope are counted, never changed). SIGTERM or SIGINT stops it before its next
 * claim or relay call (exit 2); a lost lock stops it before its next relay call (exit 2).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, fallback, http, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bsc, bscTestnet } from 'viem/chains'
import { closeDb } from '@marque/db'
import { loadKeystore } from '@marque/commerce'
import { KIND_BY_CODE, V2, isCharterChain, type CharterKind, type ReferenceAgent } from '@marque/charters'
import { signerFromPrivateKey } from '@altananetwork/sdk'
import { altanaFor, networkOf, sessionsOnce } from './charters/sessions.js'
import { keysOnceV2, previewV2, relayCheckV2, wantsSession, type AgentAdmin } from './charters/v2/keys.js'
import { agentsNeeded, anyKeyWork, liveQueues, pendingKeyWork } from './charters/pending.js'
import { readReconciled } from './charters/reconcile.js'
import { exitCodeFor, expectGrantRefusal, passOutcome } from './charters/keys-outcome.js'
import { requireActAllowlist } from './charters/act-allowlist.js'
import { assertTestnetChain, assertTestnetEndpoints, keyDirFor, signingExecutors, signingFloor, testnetAgentReady, testnetReceiptTransport } from './charters/signing-scope.js'
import { acquireOperatorLock, holdInterrupted, maySend, stopOnSignals, type OperatorLock } from './charters/operator-lock.js'
import { installRelayGuard, relayGuardInstalled } from './charters/relay-guard.js'

const DIR = process.env['CHARTERS_DIR'] ?? '/root/.marque/charters'
const CHAINS = (process.env['CHARTERS_CHAINS'] ?? '97').split(',').map(Number).filter(isCharterChain)
const DRY = process.argv.includes('--dry-run')
const ALTANA_KINDS = new Set((process.env['CHARTERS_ALTANA_KINDS'] ?? 'loan,grid,range').split(',').filter(Boolean) as CharterKind[])
const RPC: Record<56 | 97, string[]> = {
  56: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io'],
  97: ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545'],
}
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), worker: 'charters-keys', event, ...data }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
const readEnv = (name: string) => { try { return readFileSync(`${DIR}/charters.env`, 'utf8').match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1]?.trim() } catch { return undefined } }

async function main() {
  if (!CHAINS.length) throw new Error('CHARTERS_CHAINS names no supported chain')
  const only = requireActAllowlist('charters-keys grants and revokes sessions')
  const expect = process.env['CHARTERS_KEYS_EXPECT']
  if (expect !== undefined && expect !== 'grant' && expect !== 'relay-check') throw new Error('CHARTERS_KEYS_EXPECT must be grant, relay-check or unset')
  const relayCheck = expect === 'relay-check'
  if (relayCheck && DRY) throw new Error('a relay check is not a dry run: it asks the relay (and signs only a verified wallet set-up)')
  log('keys_scope', { actOnly: [...only], expect: expect ?? null, dryRun: DRY })
  let lock: OperatorLock | null = null
  const finish = (status: Record<string, unknown>, idle: boolean) => {
    const outcome = passOutcome(status, { idle, dryRun: DRY })
    // A pass that lost the operator lock is never a success, even if every step it took was verified.
    if (lock?.lost()) outcome.ok = false
    const exit = exitCodeFor(outcome, expect, only)
    log('keys_outcome', { ...outcome, exit: exit.code, reason: exit.reason })
    if (exit.code !== 0) process.exitCode = exit.code
  }
  const floor = CHAINS.map((chainId) => signingFloor(chainId)).find((block) => block !== '0') ?? '0'
  const scopedTestnet = floor !== '0'
  const executors = signingExecutors(floor)
  const configured = (process.env['BSC_TESTNET_RPC'] ?? '').split(',').map((url) => url.trim()).filter(Boolean)
  const testnet = scopedTestnet ? [...configured, ...RPC[97]] : RPC[97]
  if (scopedTestnet) await assertTestnetEndpoints([...testnet, networkOf(97).publicRpcUrl])
  // A dry run is secret-free: its database credential comes from its own environment, and it never opens charters.env
  // (which also holds the session master) and never reads the master or a keystore. A real pass reads the master only
  // after the key-free read, the expected-grant preflight and the dry-run branch, and only when there is work.
  if (DRY) {
    if (!process.env['CHARTERS_DATABASE_URL']?.trim()) throw new Error('--dry-run needs CHARTERS_DATABASE_URL in its environment (charters.env is never opened)')
    if (process.env['CHARTERS_SESSION_MASTER'] !== undefined) throw new Error('--dry-run refuses a session master in its environment')
  } else process.env['CHARTERS_DATABASE_URL'] ??= readEnv('CHARTERS_DATABASE_URL')
  // A real pass holds the operator lock from here to its last write. A dry run reads only and takes no lock.
  let unhook: () => void = () => {}
  const closeAll = async () => { unhook(); await lock?.release(); await closeDb() }
  if (!DRY) {
    lock = await acquireOperatorLock('charters-keys', { log })
    if (!lock) {
      await closeDb()
      log('keys_outcome', { ok: false, idle: false, dryRun: false, granted: 0, grantedCharters: [], exit: 4, reason: 'another operator procedure holds the operator lock: nothing was done' })
      process.exitCode = 4
      return
    }
    unhook = stopOnSignals(lock)
    // Only Charters in this pass's own CHARTERS_ACT_ONLY scope; a granting row outside it is reported, never changed.
    const interrupted = await holdInterrupted(lock, CHAINS, only)
    if (interrupted.held.length) log('keys_interrupted_held', { charters: interrupted.held })
    if (interrupted.outsideScope) log('keys_interrupted_outside_scope', { count: interrupted.outsideScope, changed: 0 })
  }
  // Unlocking a keystore is the costly part of a pass (scrypt, by design), and most minutes there is nothing
  // to grant or revoke. Read the pass's own queues first, without any key, and stop here when all are empty. The
  // If the queues cannot be read, stop before unlocking anything. The next scheduled pass can retry.
  // Operator reconciliation records (charters/reconcile.ts): read key-free; each lets one failed grant be tried once more.
  const reconciled = readReconciled(DIR)
  if (reconciled.length) log('keys_reconciled', { records: reconciled })
  const pending = await pendingKeyWork(CHAINS, undefined, liveQueues(reconciled)).catch(() => { throw new Error('Charter key queues could not be read') })
  if (!anyKeyWork(pending)) {
    // A dry run writes nothing, idle included.
    if (!DRY) try { writeFileSync(`${DIR}/keys-status.json`, JSON.stringify({ at: new Date().toISOString(), idle: true, pending }, null, 2)) } catch { /* best effort */ }
    await closeAll()
    finish({}, true)
    // PM2 counts an exit inside its first second as a failed start and stops restarting after max_restarts of them.
    // An idle pass can be that quick, so it never exits before two seconds of uptime (asleep, not working).
    await new Promise((r) => setTimeout(r, Math.max(0, 2000 - process.uptime() * 1000)))
    return
  }
  log('keys_pending', { pending })
  const clientFor = (c: 56 | 97) => {
    const transports = (c === 97 ? testnet : RPC[56]).map((url) => scopedTestnet ? testnetReceiptTransport(url) : http(url, { timeout: 20_000, retryCount: 1 }))
    return createPublicClient({ chain: c === 56 ? bsc : bscTestnet, transport: fallback(transports) }) as PublicClient
  }
  if (expect === 'grant' || relayCheck) {
    // Decided from the key-free read, before any key, relay or write: exactly a first grant of the allowlisted Charters.
    const refusal = expectGrantRefusal({ chains: CHAINS, only, pending: pending.map((p) => ({ ...p, grants: p.grants.map((g) => {
      const kind = KIND_BY_CODE[g.kind]
      return { ...g, wantsSession: kind !== undefined && wantsSession(kind, g.executors, ALTANA_KINDS, executors) }
    }) })), reconciled })
    if (refusal) {
      log('keys_expect_refused', { reason: refusal })
      await closeAll()
      log('keys_outcome', { ok: true, idle: false, dryRun: DRY, granted: 0, grantedCharters: [], exit: 3, reason: `refused before any key: ${refusal}` })
      process.exitCode = 3
      return
    }
  }
  if (DRY) {
    // Key-free and relay-free: the same queues, read only. No keystore, no Altana client, no wallet, no write.
    const preview: Record<string, unknown> = { at: new Date().toISOString(), dryRun: true }
    for (const p of pending) {
      const v2 = V2[p.chainId].fromBlock !== null ? await previewV2({ client: clientFor(p.chainId), chainId: p.chainId, altanaKinds: ALTANA_KINDS, log, reconciled }) : null
      preview[p.chainId] = { v1: { granted: 0, revoked: 0, failed: [], wouldGrant: p.v1Grants, wouldRevoke: p.v1Revokes }, v2: v2 && { granted: 0, revoked: 0, failed: [], ...v2 } }
    }
    log('keys_preview', { preview })
    await closeAll()
    finish(preview, false)
    return
  }
  const master = (process.env['CHARTERS_SESSION_MASTER'] ?? readEnv('CHARTERS_SESSION_MASTER')) as Hex | undefined
  if (!master) throw new Error('CHARTERS_SESSION_MASTER is not set')
  // Server 02's testnet: every relay answer an admin key would sign is checked first (charters/relay-guard.ts). In a
  // relay check the grant answers are checked and refused, so no grant is signed.
  if (scopedTestnet) {
    if (relayGuardInstalled()) throw new Error('the relay guard is already installed')
    const nonceClient = clientFor(97)
    installRelayGuard({
      relayUrl: networkOf(97).relayUrl ?? '', inspect: relayCheck ? ['grant', 'revoke'] : [],
      nonceOf: (wallet) => nonceClient.getTransactionCount({ address: wallet }),
      onReport: (r) => log('relay_guard', { method: r.method, step: r.step, ok: r.ok, problems: r.problems }),
    })
  } else if (relayCheck) throw new Error('the relay check runs only for Server 02\'s testnet signing scope')
  await lock!.assertHeld('unlocking agent keys')
  const needed = agentsNeeded(pending)
  if (scopedTestnet) {
    // Only agents with a new Server 02 key (testnetAgentReady). The 11 Dec keys are quarantined and Sluicegate has none
    // there: work for those agents is deferred and named, never a reason to open a key or to fail the pass.
    const deferred = (['keel', 'lattice', 'bound', 'sluicegate'] as const).filter((a) => needed.has(a) && !testnetAgentReady(a))
    if (deferred.length) log('keys_deferred_agents', { agents: deferred, note: 'no new Server 02 key for these agents yet: their work waits; no key is loaded' })
    for (const a of deferred) needed.delete(a)
  }
  const admins = new Map<ReferenceAgent, AgentAdmin>()
  for (const agent of ['keel', 'lattice', 'bound', 'sluicegate'] as const) {
    if (!needed.has(agent)) continue
    const key = loadKeystore(`${DIR}/${keyDirFor(floor, agent)}`)
    const address = privateKeyToAccount(key).address
    if (address.toLowerCase() !== executors[agent].toLowerCase()) throw new Error(`${agent} ${agent === 'keel' ? 'watcher' : 'executor'} does not match the configured address`)
    admins.set(agent, { agent, key, address })
  }
  const deferAgents = new Set((['keel', 'lattice', 'bound', 'sluicegate'] as const).filter((a) => !needed.has(a)))
  log('keys_loaded', { agents: [...admins.keys()] })
  // The watcher's key only when there is v1 work; otherwise the client is session-only and registers no wallet.
  const keelAdmin = admins.get('keel')
  const keel = { key: keelAdmin?.key, address: executors.keel as Address, master }
  const status: Record<string, unknown> = { at: new Date().toISOString() }
  for (const c of CHAINS) {
    const client = clientFor(c)
    if (lock!.stopping()) { status[c] = { error: 'stop requested before this chain: nothing sent' }; continue }
    try {
      if (expect === 'grant') await assertTestnetChain(client)
      const altanaKeel = await altanaFor([c], keel, { lock: lock! })
      if (keelAdmin) await lock!.assertHeld('v1 sessions')
      const v1 = keelAdmin ? await sessionsOnce(client, altanaKeel, c, keel, { dryRun: false, log, lock: lock! }) : { granted: 0, revoked: 0, failed: [], grantedCharters: [], notLoaded: true }
      let v2: unknown = null
      if (V2[c].fromBlock !== null) {
        // Each agent account is registered with the chain's relay once (counterfactual, no transaction) before its
        // first grant; grantSession and revokeSession then take the wallet and its signer per call. The registration
        // is a relay request, so the lock and then the stop flag are checked right before it, like every relay call.
        for (const [agent, a] of admins) {
          if (agent === 'keel') continue
          if (!(await maySend(lock!, 'wallet creation'))) throw new Error('a stop was requested before the relay wallet was created: nothing sent')
          const wallet = await altanaKeel.createWallet({ signer: signerFromPrivateKey(a.key) })
          if (wallet.address.toLowerCase() !== a.address.toLowerCase()) throw new Error(`Altana wallet for ${agent} is not its executor address`)
        }
        v2 = relayCheck
          ? { relayCheck: await relayCheckV2({ client, altana: altanaKeel, chainId: c, master, admins, altanaKinds: ALTANA_KINDS, log, reconciled, lock: lock! }) }
          : await keysOnceV2({ client, altana: altanaKeel, chainId: c, master, admins, altanaKinds: ALTANA_KINDS, dryRun: false, log, deferAgents, strict: expect === 'grant', reconciled, lock: lock! })
      }
      status[c] = { v1, v2 }
    } catch (e) {
      status[c] = { error: e instanceof Error ? e.message.slice(0, 300) : String(e) }
      log('keys_error', { chainId: c, error: status[c] })
    }
  }
  if (lock!.lost()) status['operatorLock'] = 'lost during the pass'
  try { writeFileSync(`${DIR}/keys-status.json`, JSON.stringify(status, null, 2)) } catch { /* best effort */ }
  await closeAll()
  if (relayCheck) {
    // Its own outcome: 0 only when every allowlisted Charter's grant answer passed the guard (and nothing was granted).
    const r = CHAINS.map((c) => ((status[c] as { v2?: { relayCheck?: { checked: number; passed: number; failed: unknown[] } } } | undefined)?.v2?.relayCheck) ?? null)
    const ok = !lock!.lost() && r.every((x) => x !== null && x.checked > 0 && x.passed === x.checked && x.failed.length === 0)
    log('keys_outcome', { ok, relayCheck: r, granted: 0, exit: ok ? 0 : 2, reason: ok ? 'relay check passed: the relay prepared exactly the grant, nothing was signed or sent for it' : 'relay check did not pass: see relay_guard lines' })
    if (!ok) process.exitCode = 2
    return
  }
  finish(status, false)
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
