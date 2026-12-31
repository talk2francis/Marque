import { sql } from 'drizzle-orm'
import { keccak256, parseAbi, parseEther, type Address, type Hex, type PublicClient } from 'viem'
import { BNB, BNB_TESTNET, createClient, deserializeSession, serializeSession, signerFromPrivateKey, type Session } from '@altananetwork/sdk'
import { chartersDb as db } from '@marque/db'
import type { CharterChainId } from '@marque/charters'
import { deriveSessionKey } from '@marque/charters/session-key'
import { guardAltana } from './relay-guard.js'
import { assertTestnetChain, assertTestnetRelay, checkTestnetCharter, signingExecutors, signingFloor } from './signing-scope.js'
import { allowlistSql } from './act-allowlist.js'
import { STAMP_SQL_FORMAT } from './reconcile.js'
import { maySend, OperatorLockLost, type OperatorLock } from './operator-lock.js'

/**
 * Keel's Altana sessions (AGENTS.md C7): for every final, armed guard, one session key whose only permission is
 * act() on that guard, expiring with the guard, registered on KeyStore. Revoked when the guard ends or expires.
 * Every state is checked on chain before it is recorded; the database holds only the session's public half.
 * A failure never blocks watching: the backup path and the owner cover the guard meanwhile.
 */
const keyStoreAbi = parseAbi(['function isValidKey(address user, bytes32 keyId) view returns (bool)'])
const RETRY_MS = 5 * 60_000
/** Native relay-fee allowance per session per day: a few actions at the measured testnet fee (0.00045 tBNB). */
const FEE_CAP_PER_DAY = parseEther(process.env['CHARTERS_SESSION_FEE_CAP_BNB'] ?? '0.005')

export const networkOf = (chainId: CharterChainId) => (chainId === 56 ? BNB : BNB_TESTNET)
const rowsOf = <T = Record<string, unknown>>(r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as T[]
const v1Stamp = sql.raw(`to_char(charter_watch_key.updated_at at time zone 'UTC', '${STAMP_SQL_FORMAT}')`)
/** The v1 row exactly as one claim or revocation mark left it: a fenced write changes nothing once it has moved on. */
const v1Mine = (chainId: CharterChainId, guard: string, status: string, stamp: string) =>
  sql`chain_id = ${chainId} and guard = ${guard} and version = 1 and status = ${status} and ${v1Stamp} = ${stamp}`

export interface Keel {
  /** The watcher's admin key: loaded only by the short-lived charters-keys process (S11). */
  key?: Hex
  address: Address
  master: Hex
}

export type AltanaClient = ReturnType<typeof createClient>

/**
 * Options every Altana client in Marque passes. From SDK 1.0 a wallet's first admin action is followed, by default,
 * by a separate transaction that registers the wallet in the ERC-8004 registry as "Altana Agent": for an executor
 * that would mint a second identity for an agent that already has one (invariant 18), paid from its wallet. And every
 * execute() appends a public attribution tag (ERC-8021) to the calldata, so a Charter would receive more than the
 * exact act() bytes that were simulated. Both stay off; signing-scope tests check every client.
 */
export const ALTANA_CLIENT_SAFETY = { agentIdentity: false, attribution: false } as const

/**
 * An Altana client for exactly the chains the worker runs on, with Keel's account set up on each (no transaction).
 * Setting the account up is a relay request, so it is made only under the operator lock, with the lock and then the
 * stop flag checked right before it. Without the watcher key the client is session-only and contacts no relay here.
 */
export async function altanaFor(chains: CharterChainId[], keel: Keel, opts: { lock?: Pick<OperatorLock, 'assertHeld' | 'stopping'> } = {}): Promise<AltanaClient> {
  if (chains.some((chainId) => signingFloor(chainId) !== '0')) {
    const relay = networkOf(97).relayUrl
    if (!relay) throw new Error('the Charter Testnet relay is missing')
    await assertTestnetRelay(relay)
  }
  // On Server 02's testnet the admin-key processes install the relay guard first (./relay-guard.ts); then every admin
  // call names its step to it. Without the guard installed this is the plain client.
  const client = guardAltana(createClient({ chains: chains.map(networkOf), defaultChainId: chains[0], ...ALTANA_CLIENT_SAFETY }))
  if (!keel.key) return client // session-only client: execute() through a session needs no admin key
  if (!opts.lock) throw new Error('registering the watcher wallet with the relay needs the operator lock')
  if (!(await maySend(opts.lock, 'v1 wallet creation'))) throw new Error('a stop was requested before the relay wallet was created: nothing sent')
  const w = await client.createWallet({ signer: signerFromPrivateKey(keel.key) })
  if (w.address.toLowerCase() !== keel.address.toLowerCase()) throw new Error('Altana wallet is not the watcher address')
  return client
}

/** The live Session for a guard, rebuilt from its stored public half and the derived key. */
export function sessionFor(keel: Keel, chainId: CharterChainId, guard: string, stored: unknown): Session {
  return deserializeSession(stored as Parameters<typeof deserializeSession>[0], signerFromPrivateKey(deriveSessionKey(keel.master, chainId, guard)))
}

async function keyIsValid(client: PublicClient, chainId: CharterChainId, wallet: Address, keyId: Hex): Promise<boolean> {
  return client.readContract({ address: networkOf(chainId).keyStore, abi: keyStoreAbi, functionName: 'isValidKey', args: [wallet, keyId] })
}

export interface SessionPass { granted: number; revoked: number; failed: Array<{ guard: string; step: string; error: string }>; grantedCharters: string[] }

// The two work queues are read by the pass below and by the key-free check that decides whether a pass is needed
// (./pending.ts). One definition each, so the check can never disagree with the pass about what is waiting.

/** Grant: final, not ended, not expired, at least ten minutes left, and no key yet (or a failure old enough to retry). */
export async function sessionGrantQueue(chainId: CharterChainId) {
  const floor = signingFloor(chainId)
  const keel = signingExecutors(floor).keel.toLowerCase()
  return rowsOf<{ address: string; created_tx: string; expires_at: string }>(await db().execute(sql`
    select g.address, g.created_tx, g.expires_at from charter_guard g
    left join charter_watch_key k on k.chain_id = g.chain_id and k.guard = g.address
    where g.chain_id = ${chainId} and g.final and g.ended_at is null and g.expires_at > now() + interval '10 minutes'
      and (${floor}::bigint = 0 or (g.created_block >= ${floor}::bigint and (k.guard is null or k.wallet_address = ${keel})))
      and (k.guard is null or (k.version = 1 and k.status = 'failed' and k.updated_at < now() - make_interval(secs => ${RETRY_MS / 1000})))${allowlistSql(sql`g.address`)}
    order by g.created_block limit 10`))
}

/** Revoke: the guard ended or expired and Keel's key may still be live. */
export async function sessionRevokeQueue(chainId: CharterChainId) {
  const floor = signingFloor(chainId)
  const keel = signingExecutors(floor).keel.toLowerCase()
  return rowsOf<{ guard: string; session: unknown; key_id: string; status: string }>(await db().execute(sql`
    select k.guard, k.session, k.key_id, k.status from charter_watch_key k join charter_guard g on g.chain_id = k.chain_id and g.address = k.guard
    where k.chain_id = ${chainId} and k.version = 1 and k.status in ('registered', 'revoking') and (g.ended_at is not null or g.expires_at <= now())
      and (${floor}::bigint = 0 or (g.created_block >= ${floor}::bigint and k.wallet_address = ${keel}))${allowlistSql(sql`k.guard`)}
    limit 10`))
}

/**
 * The v1 (Keel) session pass. Like the v2 pass it runs only under the operator lock (./operator-lock.ts): the lock is
 * re-checked, then the stop flag, right before each relay call; it only ever reads or writes v1 rows (version 1), so
 * it can never take, change or revoke a v2 row such as a Range Keeper's; and each result write names the exact row
 * state its own claim or revocation mark made, so a stale pass never overwrites a newer state.
 */
export async function sessionsOnce(client: PublicClient, altana: AltanaClient, chainId: CharterChainId, keel: Keel, opts: { dryRun: boolean; log: (e: string, d: Record<string, unknown>) => void; lock?: Pick<OperatorLock, 'assertHeld' | 'stopping'> }): Promise<SessionPass> {
  if (!opts.dryRun && !opts.lock) throw new Error('a v1 session pass that may call the relay must hold the operator lock')
  const lock = opts.lock ?? { assertHeld: async () => undefined, stopping: () => false }
  const out: SessionPass = { granted: 0, revoked: 0, failed: [], grantedCharters: [] }
  const floor = signingFloor(chainId)
  if (!keel.key) throw new Error('sessionsOnce needs the watcher admin key (charters-keys process only)')
  const admin = signerFromPrivateKey(keel.key)
  const wallet = { address: keel.address }

  const toGrant = await sessionGrantQueue(chainId)
  for (const g of toGrant) {
    const expiry = Math.floor(new Date(g.expires_at).getTime() / 1000)
    try { await checkTestnetCharter(client, { floor, kind: 'v1', charter: g.address, createdTx: g.created_tx, executor: keel.address, expiry }) }
    catch { opts.log('testnet_charter_refused', { chainId, guard: g.address }); continue }
    if (opts.dryRun) { opts.log('session_would_grant', { chainId, guard: g.address }); continue }
    if (lock.stopping()) { out.failed.push({ guard: g.address, step: 'stopped_before_claim', error: 'stop requested: not claimed, nothing sent' }); break }
    await lock.assertHeld('v1 claim')
    // A new row, or the failed v1 row the queue read: never a v2 row, never a row in any other state.
    const [claim] = rowsOf<{ stamp: string }>(await db().execute(sql`insert into charter_watch_key (chain_id, guard, wallet_address, expiry, status, updated_at)
      values (${chainId}, ${g.address}, ${keel.address.toLowerCase()}, ${new Date(expiry * 1000).toISOString()}, 'granting', now())
      on conflict (chain_id, guard) do update set status = 'granting', error = null, updated_at = clock_timestamp()
        where charter_watch_key.version = 1 and charter_watch_key.status = 'failed'
      returning ${v1Stamp} as stamp`))
    if (!claim) { opts.log('session_claim_lost', { chainId, guard: g.address }); continue }
    const mine = v1Mine(chainId, g.address, 'granting', claim.stamp)
    let send: boolean
    try { send = await maySend(lock, 'v1 relay submission') } catch (e) {
      await db().execute(sql`update charter_watch_key set status = 'failed', error = 'claimed, but the operator lock was lost before the relay was called: no request sent', updated_at = now() where ${mine}`).catch(() => null)
      throw e
    }
    if (!send) {
      await db().execute(sql`update charter_watch_key set status = 'failed', error = 'claimed, but a stop was requested before the relay was called: no request sent', updated_at = now() where ${mine}`)
      out.failed.push({ guard: g.address, step: 'stopped_before_send', error: 'stop requested after the claim: nothing sent' })
      break
    }
    try {
      const granted = await altana.grantSession({
        wallet, signer: admin, chainId,
        permissions: { calls: [{ to: g.address as Address, signature: 'act()' }], spend: [{ limit: FEE_CAP_PER_DAY, period: 'day' }] },
        expiry, sessionSigner: signerFromPrivateKey(deriveSessionKey(keel.master, chainId, g.address)), register: true,
      })
      const keyId = keccak256(granted.publicKey)
      let valid = await keyIsValid(client, chainId, keel.address, keyId)
      if (!valid && await maySend(lock, 'v1 fallback registration')) {
        await altana.registerSessionKey({ wallet, signer: admin, session: granted, chainId }).catch(() => null)
        valid = await keyIsValid(client, chainId, keel.address, keyId)
      }
      const recorded = rowsOf(await db().execute(sql`update charter_watch_key set session_public_key = ${granted.publicKey}, key_id = ${keyId},
          session = ${JSON.stringify(serializeSession(granted))}::jsonb, grant_tx = ${granted.transactionHash ?? null}, registered = ${valid},
          status = ${valid ? 'registered' : 'failed'}, error = ${valid ? null : 'granted, but KeyStore does not show the key yet'}, updated_at = now(), last_checked_at = now()
        where ${mine} returning guard`)).length === 1
      if (!recorded) {
        out.failed.push({ guard: g.address, step: 'result_not_recorded', error: 'the row changed while the relay request was in flight: its newer state was kept' })
        opts.log('session_result_not_recorded', { chainId, guard: g.address, tx: granted.transactionHash ?? null, keyId, registered: valid })
        continue
      }
      if (valid) { out.granted += 1; out.grantedCharters.push(g.address.toLowerCase()) }
      else out.failed.push({ guard: g.address, step: 'register', error: 'KeyStore does not show the key' })
      opts.log('session_granted', { chainId, guard: g.address, tx: granted.transactionHash ?? null, keyId, registered: valid })
    } catch (e) {
      const error = e instanceof Error ? e.message.slice(0, 300) : String(e)
      await db().execute(sql`update charter_watch_key set status = 'failed', error = ${error}, updated_at = now() where ${mine}`)
      out.failed.push({ guard: g.address, step: 'grant', error })
      opts.log('session_grant_failed', { chainId, guard: g.address, error })
      if (e instanceof OperatorLockLost) throw e
    }
  }

  const toRevoke = await sessionRevokeQueue(chainId)
  for (const k of toRevoke) {
    if (opts.dryRun) { opts.log('session_would_revoke', { chainId, guard: k.guard }); continue }
    if (lock.stopping()) { out.failed.push({ guard: k.guard, step: 'stopped_before_revoke', error: 'stop requested: nothing sent' }); break }
    await lock.assertHeld('v1 revocation mark')
    const [mark] = rowsOf<{ stamp: string }>(await db().execute(sql`update charter_watch_key set status = 'revoking', updated_at = clock_timestamp()
      where chain_id = ${chainId} and guard = ${k.guard} and version = 1 and status = ${k.status} returning ${v1Stamp} as stamp`))
    if (!mark) { opts.log('session_revoke_row_changed', { chainId, guard: k.guard }); continue }
    const mine = v1Mine(chainId, k.guard, 'revoking', mark.stamp)
    try {
      // An expired key is already refused by the account; revoking it keeps KeyStore reads honest.
      const stillValid = await keyIsValid(client, chainId, keel.address, k.key_id as Hex)
      let tx: string | null = null
      if (stillValid) {
        if (floor !== '0') await assertTestnetChain(client)
        if (!(await maySend(lock, 'v1 revocation'))) {
          await db().execute(sql`update charter_watch_key set error = 'stop requested before the revocation was sent: nothing sent', updated_at = now() where ${mine}`)
          out.failed.push({ guard: k.guard, step: 'stopped_before_revoke', error: 'stop requested: nothing sent' })
          break
        }
        const r = await altana.revokeSession({ wallet, signer: admin, session: sessionFor(keel, chainId, k.guard, k.session), chainId })
        tx = r.transactionHash ?? null
      }
      const after = await keyIsValid(client, chainId, keel.address, k.key_id as Hex)
      const recorded = rowsOf(await db().execute(sql`update charter_watch_key set status = ${after ? 'revoking' : 'revoked'}, revoke_tx = coalesce(${tx}, revoke_tx),
          error = ${after ? 'revocation sent, KeyStore still shows the key' : null}, updated_at = now(), last_checked_at = now()
        where ${mine} returning guard`)).length === 1
      if (!recorded) opts.log('session_revoke_not_recorded', { chainId, guard: k.guard, tx, confirmed: !after })
      if (!after) out.revoked += 1
      else out.failed.push({ guard: k.guard, step: 'revoke_unconfirmed', error: 'KeyStore still shows the key' })
      opts.log('session_revoked', { chainId, guard: k.guard, tx, confirmed: !after })
    } catch (e) {
      const error = e instanceof Error ? e.message.slice(0, 300) : String(e)
      await db().execute(sql`update charter_watch_key set error = ${error}, updated_at = now() where ${mine}`)
      out.failed.push({ guard: k.guard, step: 'revoke', error })
      opts.log('session_revoke_failed', { chainId, guard: k.guard, error })
      if (e instanceof OperatorLockLost) throw e
    }
  }
  return out
}
