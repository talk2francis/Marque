import { sql } from 'drizzle-orm'
import { keccak256, parseAbi, parseEther, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { deserializeSession, serializeSession, signerFromPrivateKey, type Session } from '@altananetwork/sdk'
import { chartersDb as db } from '@marque/db'
import { EXECUTORS, KIND_BY_CODE, OPEN_KINDS, AGENT_FOR_KIND, type CharterChainId, type CharterKind, type ReferenceAgent } from '@marque/charters'
import { deriveSessionKeyV2 } from '@marque/charters/session-key'
import { networkOf, type AltanaClient } from '../sessions.js'
import { assertTestnetChain, checkTestnetCharter, signingExecutors, signingFloor } from '../signing-scope.js'
import { allowlistSql } from '../act-allowlist.js'
import { STAMP_SQL_FORMAT } from '../reconcile.js'
import { maySend, OperatorLockLost, type OperatorLock } from '../operator-lock.js'
import { relayGuardInspects } from '../relay-guard.js'

/**
 * v2 Altana sessions (AGENTS.md C9): for every final, armed charter of a kind that uses Altana, one session key
 * per charter, owned by that kind's reference agent, whose only permission is act() on that charter, expiring with
 * it, registered on KeyStore, revoked when it ends or expires and verified both times. A named kind (grid, range)
 * gets a session only when the owner named the agent's executor: otherwise the key could never act.
 * Runs only in the short-lived charters-keys process, the one place agent admin keys are loaded.
 */
const keyStoreAbi = parseAbi(['function isValidKey(address user, bytes32 keyId) view returns (bool)'])
const FEE_CAP_PER_DAY = parseEther(process.env['CHARTERS_SESSION_FEE_CAP_BNB'] ?? '0.005')
const rowsOf = <T = Record<string, unknown>>(r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as T[]

export interface AgentAdmin { agent: ReferenceAgent; key: Hex; address: Address }

export function sessionForV2(master: Hex, chainId: CharterChainId, kind: CharterKind, charter: string, stored: unknown): Session {
  return deserializeSession(stored as Parameters<typeof deserializeSession>[0], signerFromPrivateKey(deriveSessionKeyV2(master, chainId, kind, charter)))
}

/** The session public key and KeyStore key id derived from the master: what a grant for this Charter must register. */
export function derivedSessionKey(master: Hex, chainId: CharterChainId, kind: CharterKind, charter: string): { publicKey: Hex; keyId: Hex } {
  const publicKey = privateKeyToAccount(deriveSessionKeyV2(master, chainId, kind, charter)).publicKey
  return { publicKey, keyId: keccak256(publicKey) }
}

/** Whether a charter of this kind should carry an Altana session for its agent. */
export function wantsSession(kind: CharterKind, namedExecutors: string[], altanaKinds: ReadonlySet<CharterKind>, executors: Readonly<typeof EXECUTORS> = EXECUTORS): boolean {
  if (!altanaKinds.has(kind)) return false
  if (OPEN_KINDS.has(kind)) return true
  return namedExecutors.map((e) => e.toLowerCase()).includes(executors[AGENT_FOR_KIND[kind]].toLowerCase())
}

/** The one grant request for a v2 Charter: shared by the grant pass and the relay check, so both ask for the same thing. */
export function grantRequestV2(x: { chainId: CharterChainId; master: Hex }, charter: string, kind: CharterKind, admin: AgentAdmin, expiry: number): Parameters<AltanaClient['grantSession']>[0] & { signer: ReturnType<typeof signerFromPrivateKey>; wallet: { address: Address } } {
  return {
    wallet: { address: admin.address }, signer: signerFromPrivateKey(admin.key), chainId: x.chainId,
    permissions: { calls: [{ to: charter as Address, signature: 'act()' }], spend: [{ limit: FEE_CAP_PER_DAY, period: 'day' as const }] },
    expiry, sessionSigner: signerFromPrivateKey(deriveSessionKeyV2(x.master, x.chainId, kind, charter)), register: true,
  }
}

export interface KeysPass {
  granted: number; revoked: number; skipped: number; deferred: number; failed: Array<{ charter: string; step: string; error: string }>; grantedCharters: string[]
  /** Rows left held (an ambiguous grant not conclusively resolved) and rows another pass claimed first. */
  held: number; claimLost: number
}
/** A failed grant reconciled by an operator record (../reconcile.ts): the Charter and the row's recorded updated_at. */
export type Reconciled = ReadonlyArray<{ charter: string; at: string }>
const keyStamp = sql.raw(`to_char(k.updated_at at time zone 'UTC', '${STAMP_SQL_FORMAT}')`)
const rowStamp = sql.raw(`to_char(charter_watch_key.updated_at at time zone 'UTC', '${STAMP_SQL_FORMAT}')`)
const reconciledSql = (stamp: typeof keyStamp, guard: ReturnType<typeof sql>, reconciled: Reconciled) => reconciled.length === 0
  ? sql`false`
  : sql`(lower(${guard}), ${stamp}) in (${sql.join(reconciled.map((r) => sql`(${r.charter.toLowerCase()}, ${r.at})`), sql`, `)})`

// Read by the pass below and by the key-free check that decides whether a pass is needed (../pending.ts).
const executorForKind = (executors: Readonly<typeof EXECUTORS>) => sql`case c.kind ${sql.join(
  Object.entries(KIND_BY_CODE).map(([code, kind]) => sql`when ${Number(code)} then ${executors[AGENT_FOR_KIND[kind]].toLowerCase()}`),
  sql` `,
)} end`

/**
 * Final, armed charters with at least ten minutes left and no key row yet. A failed grant is never retried on its own
 * (an invalid KeyStore reading does not prove its relay request cannot still land): only when an operator record
 * reconciles that exact row state. A held row is never queued for a grant.
 */
export async function v2GrantQueue(chainId: CharterChainId, reconciled: Reconciled = []) {
  const floor = signingFloor(chainId)
  const executor = executorForKind(signingExecutors(floor))
  return rowsOf<{ address: string; kind: number; executors: string[]; created_tx: string; expires_at: string; key_status: string | null; key_updated_at: string | null }>(await db().execute(sql`
    select c.address, c.kind, c.executors, c.created_tx, c.expires_at, k.status as key_status, ${keyStamp} as key_updated_at from charter_v2 c
    left join charter_watch_key k on k.chain_id = c.chain_id and k.guard = c.address
    where c.chain_id = ${chainId} and c.final and c.ended_at is null and c.expires_at > now() + interval '10 minutes'
      and (${floor}::bigint = 0 or (c.created_block >= ${floor}::bigint and (k.guard is null or k.wallet_address = ${executor})))
      and (k.guard is null or (k.status = 'failed' and ${reconciledSql(keyStamp, sql`k.guard`, reconciled)}))${allowlistSql(sql`c.address`)}
    order by c.created_block limit 10`))
}

/** Sessions of charters that ended or expired and may still be live on KeyStore (a held, ambiguous grant included). */
export async function v2RevokeQueue(chainId: CharterChainId) {
  const floor = signingFloor(chainId)
  const executor = executorForKind(signingExecutors(floor))
  return rowsOf<{ guard: string; kind: number; agent: ReferenceAgent; session: unknown; key_id: string | null; status: string }>(await db().execute(sql`
    select k.guard, k.kind, k.agent, k.session, k.key_id, k.status from charter_watch_key k join charter_v2 c on c.chain_id = k.chain_id and c.address = k.guard
    where k.chain_id = ${chainId} and k.version = 2 and k.status in ('registered', 'revoking', 'held') and (c.ended_at is not null or c.expires_at <= now())
      and (${floor}::bigint = 0 or (c.created_block >= ${floor}::bigint and k.wallet_address = ${executor}))${allowlistSql(sql`k.guard`)}
    limit 10`))
}

/**
 * The one claim a grant makes before it calls the relay: atomic per row across concurrent passes on any host. It takes
 * a Charter with no key row, or a failed row an operator reconciled at exactly its current updated_at (which this
 * claim then moves, so one record allows one attempt). A held, granting or registered row is never taken.
 * Returns the claimed row's updated_at to the microsecond (the claim's own stamp), or null when it took nothing: every
 * later write for this grant names that stamp, so it changes nothing once another holder has moved the row on.
 */
export async function claimV2Grant(c: { chainId: CharterChainId; charter: string; wallet: string; expiresAt: Date; kindCode: number; agent: ReferenceAgent; reconciled: Reconciled }): Promise<string | null> {
  const claimed = rowsOf<{ stamp: string }>(await db().execute(sql`insert into charter_watch_key (chain_id, guard, wallet_address, expiry, status, kind, agent, version, updated_at)
    values (${c.chainId}, ${c.charter}, ${c.wallet.toLowerCase()}, ${c.expiresAt.toISOString()}, 'granting', ${c.kindCode}, ${c.agent}, 2, now())
    on conflict (chain_id, guard) do update set status = 'granting', error = null, updated_at = clock_timestamp()
      where charter_watch_key.status = 'failed' and ${reconciledSql(rowStamp, sql`charter_watch_key.guard`, c.reconciled)}
    returning ${rowStamp} as stamp`))
  return claimed.length === 1 ? claimed[0]!.stamp : null
}

/** The row exactly as one claim (or one revocation mark) left it: a fenced write changes nothing once it has moved on. */
const stillMine = (chainId: CharterChainId, charter: string, status: string, stamp: string) =>
  sql`chain_id = ${chainId} and guard = ${charter} and version = 2 and status = ${status} and ${rowStamp} = ${stamp}`

export async function keysOnceV2(x: {
  client: PublicClient; altana: AltanaClient; chainId: CharterChainId; master: Hex
  admins: Map<ReferenceAgent, AgentAdmin>; altanaKinds: ReadonlySet<CharterKind>; dryRun: boolean
  log: (e: string, d: Record<string, unknown>) => void
  /** Agents whose key this pass did not unlock because its key-free read found no work for them: their rows wait. */
  deferAgents?: ReadonlySet<ReferenceAgent>
  /**
   * The expected-grant pass (CHARTERS_KEYS_EXPECT=grant): no revocations; no fallback registration and no retry after
   * an unverified or ambiguous relay answer. The row is held instead (never picked up again by a grant queue, still
   * revocable through its derived key), and the registered key must be the one derived for this Charter.
   */
  strict?: boolean
  /** Failed grants an operator reconciled (../reconcile.ts); each allows exactly one new attempt. */
  reconciled?: Reconciled
  /**
   * The operator lock this pass holds (../operator-lock.ts): re-checked before each claim and each relay call; a
   * stop request ends the pass before its next claim. Required for any pass that is not a dry run.
   */
  lock?: Pick<OperatorLock, 'assertHeld' | 'stopping'>
}): Promise<KeysPass> {
  if (!x.dryRun && !x.lock) throw new Error('a key pass that may call the relay must hold the operator lock')
  const lock = x.lock ?? { assertHeld: async () => undefined, stopping: () => false }
  const out: KeysPass = { granted: 0, revoked: 0, skipped: 0, deferred: 0, failed: [], grantedCharters: [], held: 0, claimLost: 0 }
  const reconciled = x.reconciled ?? []
  const floor = signingFloor(x.chainId)
  const executors = signingExecutors(floor)
  const valid = (wallet: Address, keyId: Hex) => x.client.readContract({ address: networkOf(x.chainId).keyStore, abi: keyStoreAbi, functionName: 'isValidKey', args: [wallet, keyId] })

  const toGrant = await v2GrantQueue(x.chainId, reconciled)
  for (const c of toGrant) {
    const kind = KIND_BY_CODE[c.kind]!
    const admin = x.admins.get(AGENT_FOR_KIND[kind])
    const wants = wantsSession(kind, c.executors, x.altanaKinds, executors)
    if (wants && !admin && x.deferAgents?.has(AGENT_FOR_KIND[kind])) {
      // Armed after this pass read its queues: not recorded, so the next pass (which unlocks this agent) grants it.
      out.deferred += 1
      x.log('v2_session_deferred', { chainId: x.chainId, charter: c.address, kind })
      continue
    }
    if (!wants || !admin) {
      // Recorded once, so the charter does not crowd the grant queue: its agent acts directly or not at all.
      out.skipped += 1
      if (!x.dryRun) await db().execute(sql`insert into charter_watch_key (chain_id, guard, wallet_address, expiry, status, kind, agent, version, error, updated_at)
        values (${x.chainId}, ${c.address}, ${executors[AGENT_FOR_KIND[kind]].toLowerCase()}, ${c.expires_at}, 'none', ${c.kind}, ${AGENT_FOR_KIND[kind]}, 2,
          ${!wants ? 'no session for this charter: direct sends only' : 'agent admin key not loaded'}, now())
        on conflict (chain_id, guard) do nothing`)
      continue
    }
    const expiry = Math.floor(new Date(c.expires_at).getTime() / 1000)
    try { await checkTestnetCharter(x.client, { floor, kind, charter: c.address, createdTx: c.created_tx, executor: admin.address, expiry }) }
    catch { x.log('testnet_charter_refused', { chainId: x.chainId, charter: c.address }); continue }
    if (x.dryRun) { x.log('v2_session_would_grant', { chainId: x.chainId, charter: c.address, kind }); continue }
    const derived = derivedSessionKey(x.master, x.chainId, kind, c.address)
    // KeyStore already showing the derived key means an earlier request landed after all: hold, never grant again.
    if (await valid(admin.address, derived.keyId)) {
      await lock.assertHeld('holding a key KeyStore already shows')
      // Only a Charter with no row yet, or the failed row the queue read: never a row another holder moved on.
      await db().execute(sql`insert into charter_watch_key (chain_id, guard, wallet_address, expiry, status, kind, agent, version, key_id, session_public_key, error, updated_at, last_checked_at)
        values (${x.chainId}, ${c.address}, ${admin.address.toLowerCase()}, ${new Date(expiry * 1000).toISOString()}, 'held', ${c.kind}, ${admin.agent}, 2, ${derived.keyId}, ${derived.publicKey},
          'KeyStore already shows the derived key before this grant: held for review', now(), now())
        on conflict (chain_id, guard) do update set status = 'held', key_id = excluded.key_id, session_public_key = excluded.session_public_key,
          error = excluded.error, updated_at = now(), last_checked_at = now()
        where charter_watch_key.status = 'failed' and charter_watch_key.version = 2`)
      out.held += 1
      out.failed.push({ charter: c.address, step: 'key_already_valid', error: 'KeyStore already shows the derived key' })
      x.log('v2_session_key_already_valid', { chainId: x.chainId, charter: c.address, keyId: derived.keyId })
      continue
    }
    if (lock.stopping()) {
      // A stop was requested: nothing is claimed or sent for this or any later Charter; the next pass grants them.
      out.failed.push({ charter: c.address, step: 'stopped_before_claim', error: 'stop requested: not claimed, nothing sent' })
      x.log('v2_session_stopped_before_claim', { chainId: x.chainId, charter: c.address })
      break
    }
    await lock.assertHeld('claim')
    // One claim per row, atomic across concurrent passes on any host: a new row, or a failed row an operator
    // reconciled at exactly this updated_at. A second pass finds the row granting (or its stamp moved) and gets none.
    const stamp = await claimV2Grant({ chainId: x.chainId, charter: c.address, wallet: admin.address, expiresAt: new Date(expiry * 1000), kindCode: c.kind, agent: admin.agent, reconciled })
    if (stamp === null) {
      out.claimLost += 1
      x.log('v2_session_claim_lost', { chainId: x.chainId, charter: c.address })
      continue
    }
    const mine = stillMine(x.chainId, c.address, 'granting', stamp)
    // Claimed, but nothing sent: record exactly that (still never retried without a reconciliation record).
    const unsent = (why: string) => db().execute(sql`update charter_watch_key set status = 'failed', error = ${`claimed, but ${why} before the relay was called: no request sent`}, updated_at = now()
      where ${mine}`).catch(() => null)
    let send: boolean
    try { send = await maySend(lock, 'relay submission') } catch (e) { await unsent('the operator lock was lost'); throw e }
    if (!send) {
      // A stop requested before, or while, the lock was checked: the request is not made.
      await unsent('a stop was requested')
      out.failed.push({ charter: c.address, step: 'stopped_before_send', error: 'stop requested after the claim: nothing sent' })
      x.log('v2_session_stopped_before_send', { chainId: x.chainId, charter: c.address })
      break
    }
    try {
      const request = grantRequestV2(x, c.address, kind, admin, expiry)
      const { signer, wallet } = request
      const granted = await x.altana.grantSession(request)
      const keyId = keccak256(granted.publicKey)
      const sameKey = granted.publicKey.toLowerCase() === derived.publicKey.toLowerCase()
      let ok = sameKey && await valid(admin.address, keyId)
      if (!ok && sameKey && !x.strict && await maySend(lock, 'fallback registration')) {
        await x.altana.registerSessionKey({ wallet, signer, session: granted, chainId: x.chainId }).catch(() => null)
        ok = await valid(admin.address, keyId)
      }
      // Anything short of KeyStore showing the derived key is ambiguous (the request may still land): held, never
      // failed, so no grant queue picks it up again; it leaves held only when KeyStore shows it (then it is revoked).
      const failStatus = 'held'
      const why = !sameKey ? 'granted a session key that is not the one derived for this Charter' : 'granted, but KeyStore does not show the key yet'
      const recorded = rowsOf(await db().execute(sql`update charter_watch_key set session_public_key = ${granted.publicKey}, key_id = ${keyId},
          session = ${JSON.stringify(serializeSession(granted))}::jsonb, grant_tx = ${granted.transactionHash ?? null}, registered = ${ok},
          status = ${ok ? 'registered' : failStatus}, error = ${ok ? null : why}, updated_at = now(), last_checked_at = now()
        where ${mine} returning guard`)).length === 1
      if (!recorded) {
        // The row moved on while the request was in flight (this process lost the lock and a new holder held it, or
        // an operator recorded a newer state): that newer state stands. The result is logged, never written.
        out.failed.push({ charter: c.address, step: 'result_not_recorded', error: 'the row changed while the relay request was in flight: its newer state was kept' })
        x.log('v2_session_result_not_recorded', { chainId: x.chainId, charter: c.address, tx: granted.transactionHash ?? null, keyId, registered: ok })
        continue
      }
      if (ok) { out.granted += 1; out.grantedCharters.push(c.address.toLowerCase()) }
      else out.held += 1
      if (!ok) out.failed.push({ charter: c.address, step: sameKey ? 'register' : 'session_key_mismatch', error: why })
      x.log('v2_session_granted', { chainId: x.chainId, charter: c.address, kind, agent: admin.agent, tx: granted.transactionHash ?? null, keyId, registered: ok })
    } catch (e) {
      const error = e instanceof Error ? e.message.slice(0, 300) : String(e)
      {
        // Ambiguous in every mode: the relay may still register the key. Hold the row with the derived key id, report
        // what KeyStore shows now (not proof either way), and never retry or register by fallback.
        const shown = await valid(admin.address, derived.keyId).catch(() => null)
        const recorded = rowsOf(await db().execute(sql`update charter_watch_key set status = 'held', key_id = ${derived.keyId}, session_public_key = ${derived.publicKey},
            error = ${`ambiguous grant, held for review (KeyStore shows the key: ${shown === null ? 'unknown' : shown}): ${error}`.slice(0, 500)}, updated_at = now()
          where ${mine} returning guard`)).length === 1
        if (!recorded) x.log('v2_session_result_not_recorded', { chainId: x.chainId, charter: c.address, tx: null, keyId: derived.keyId, registered: false })
        out.held += 1
        out.failed.push({ charter: c.address, step: 'grant_ambiguous', error })
        x.log('v2_session_grant_held', { chainId: x.chainId, charter: c.address, keyId: derived.keyId, keyStoreShowsKey: shown })
      }
      if (e instanceof OperatorLockLost) throw e
    }
  }

  if (x.strict) {
    // The expected-grant pass never revokes (its preflight refused any revocation work before a key was unlocked).
    return out
  }

  const toRevoke = await v2RevokeQueue(x.chainId)
  for (const k of toRevoke) {
    if (lock.stopping()) { out.failed.push({ charter: k.guard, step: 'stopped_before_revoke', error: 'stop requested: nothing sent' }); break }
    const admin = x.admins.get(k.agent)
    if (!admin) { out.deferred += 1; continue }
    if (x.dryRun) { x.log('v2_session_would_revoke', { chainId: x.chainId, charter: k.guard }); continue }
    if (k.status === 'held') {
      // A held (ambiguous) grant leaves held only on proof: KeyStore showing the key, which is then revoked below.
      // An invalid reading now is not proof a pending relay request cannot still register it: stay held, look again.
      const derived = derivedSessionKey(x.master, x.chainId, KIND_BY_CODE[k.kind]!, k.guard)
      const shows = await valid(admin.address, (k.key_id ?? derived.keyId) as Hex).catch(() => null)
      if (shows !== true) {
        await db().execute(sql`update charter_watch_key set last_checked_at = now() where chain_id = ${x.chainId} and guard = ${k.guard} and version = 2 and status = 'held'`)
        out.held += 1
        x.log('v2_session_held_unresolved', { chainId: x.chainId, charter: k.guard, keyStoreShowsKey: shows })
        continue
      }
    }
    await lock.assertHeld('marking the revocation')
    // The row exactly as the queue read it; the mark's own stamp then fences every later write of this revocation.
    const [mark] = rowsOf<{ stamp: string }>(await db().execute(sql`update charter_watch_key set status = 'revoking', updated_at = clock_timestamp()
      where chain_id = ${x.chainId} and guard = ${k.guard} and version = 2 and status = ${k.status} returning ${rowStamp} as stamp`))
    if (!mark) { x.log('v2_session_revoke_row_changed', { chainId: x.chainId, charter: k.guard }); continue }
    const mine = stillMine(x.chainId, k.guard, 'revoking', mark.stamp)
    try {
      let tx: string | null = null
      // A held row may have no stored session: revoke by the key derived for this Charter (the SDK takes a public key).
      const derived = derivedSessionKey(x.master, x.chainId, KIND_BY_CODE[k.kind]!, k.guard)
      const keyIdOf = (k.key_id ?? derived.keyId) as Hex
      k.key_id = keyIdOf
      if (await valid(admin.address, keyIdOf)) {
        if (floor !== '0') await assertTestnetChain(x.client)
        if (!(await maySend(lock, 'revocation'))) {
          await db().execute(sql`update charter_watch_key set error = 'stop requested before the revocation was sent: nothing sent', updated_at = now() where ${mine}`)
          out.failed.push({ charter: k.guard, step: 'stopped_before_revoke', error: 'stop requested: nothing sent' })
          break
        }
        const session = k.session ? sessionForV2(x.master, x.chainId, KIND_BY_CODE[k.kind]!, k.guard, k.session) : derived.publicKey
        const r = await x.altana.revokeSession({ wallet: { address: admin.address }, signer: signerFromPrivateKey(admin.key), session, chainId: x.chainId })
        tx = r.transactionHash ?? null
        x.log('v2_session_revoke_sent', { chainId: x.chainId, charter: k.guard, status: r.status, statusCode: r.statusCode ?? null, callsId: r.callsId })
      }
      const after = await valid(admin.address, k.key_id as Hex)
      const recorded = rowsOf(await db().execute(sql`update charter_watch_key set status = ${after ? 'revoking' : 'revoked'}, revoke_tx = coalesce(${tx}, revoke_tx),
          error = ${after ? 'revocation sent, KeyStore still shows the key' : null}, updated_at = now(), last_checked_at = now()
        where ${mine} returning guard`)).length === 1
      if (!recorded) x.log('v2_session_revoke_not_recorded', { chainId: x.chainId, charter: k.guard, tx, confirmed: !after })
      // Containment counts only when KeyStore no longer shows the key; anything less is a failed revoke for the outcome.
      if (!after) out.revoked += 1
      else out.failed.push({ charter: k.guard, step: 'revoke_unconfirmed', error: 'KeyStore still shows the key' })
      x.log('v2_session_revoked', { chainId: x.chainId, charter: k.guard, tx, confirmed: !after })
    } catch (e) {
      const error = e instanceof Error ? e.message.slice(0, 300) : String(e)
      await db().execute(sql`update charter_watch_key set error = ${error}, updated_at = now() where ${mine}`)
      out.failed.push({ charter: k.guard, step: 'revoke', error })
      if (e instanceof OperatorLockLost) throw e
    }
  }
  return out
}

/**
 * The dry run of a key pass (charters-keys --dry-run): what a real pass would grant and revoke, read from the same
 * queues with no key unlocked, no relay client and no database write. A grant is "would grant" only when the Charter
 * wants a session and passes the same on-chain testnet check a real grant runs first, against the agent's address.
 */
export async function previewV2(x: { client: PublicClient; chainId: CharterChainId; altanaKinds: ReadonlySet<CharterKind>; log: (e: string, d: Record<string, unknown>) => void; reconciled?: Reconciled }) {
  const floor = signingFloor(x.chainId)
  const executors = signingExecutors(floor)
  const out = { wouldGrant: [] as string[], wouldRecordNoSession: [] as string[], refused: [] as string[], wouldRevoke: [] as string[] }
  for (const c of await v2GrantQueue(x.chainId, x.reconciled ?? [])) {
    const kind = KIND_BY_CODE[c.kind]!
    if (!wantsSession(kind, c.executors, x.altanaKinds, executors)) { out.wouldRecordNoSession.push(c.address.toLowerCase()); continue }
    const expiry = Math.floor(new Date(c.expires_at).getTime() / 1000)
    try { await checkTestnetCharter(x.client, { floor, kind, charter: c.address, createdTx: c.created_tx, executor: executors[AGENT_FOR_KIND[kind]] as Address, expiry }) }
    catch { out.refused.push(c.address.toLowerCase()); x.log('testnet_charter_refused', { chainId: x.chainId, charter: c.address }); continue }
    out.wouldGrant.push(c.address.toLowerCase())
    x.log('v2_session_would_grant', { chainId: x.chainId, charter: c.address, kind, retry: c.key_status !== null })
  }
  for (const k of await v2RevokeQueue(x.chainId)) { out.wouldRevoke.push(k.guard.toLowerCase()); x.log('v2_session_would_revoke', { chainId: x.chainId, charter: k.guard }) }
  return out
}

/**
 * The relay check (CHARTERS_KEYS_EXPECT=relay-check; orchestrator, 31 Dec 2026): before any real grant, ask the live
 * relay to prepare exactly the grant the pass would make, for each allowlisted Charter, and have the relay guard check
 * the answer (../relay-guard.ts): digest, chain binding, executor, session permissions, expiry, fees, preCalls. The
 * guard refuses every grant answer in this mode, passed or not, so nothing is signed, nothing is submitted and no row
 * is claimed or written. Refuses to run unless the guard is installed and inspecting grants.
 */
export async function relayCheckV2(x: {
  client: PublicClient; altana: AltanaClient; chainId: CharterChainId; master: Hex
  admins: Map<ReferenceAgent, AgentAdmin>; altanaKinds: ReadonlySet<CharterKind>
  log: (e: string, d: Record<string, unknown>) => void; reconciled?: Reconciled; lock: Pick<OperatorLock, 'assertHeld' | 'stopping'>
}): Promise<{ checked: number; passed: number; failed: Array<{ charter: string; error: string }> }> {
  if (!relayGuardInspects('grant')) throw new Error('the relay check needs the relay guard installed and inspecting grants: nothing was asked')
  const out = { checked: 0, passed: 0, failed: [] as Array<{ charter: string; error: string }> }
  const floor = signingFloor(x.chainId)
  const executors = signingExecutors(floor)
  for (const c of await v2GrantQueue(x.chainId, x.reconciled ?? [])) {
    const kind = KIND_BY_CODE[c.kind]!
    const admin = x.admins.get(AGENT_FOR_KIND[kind])
    if (!admin || !wantsSession(kind, c.executors, x.altanaKinds, executors)) continue
    const expiry = Math.floor(new Date(c.expires_at).getTime() / 1000)
    try { await checkTestnetCharter(x.client, { floor, kind, charter: c.address, createdTx: c.created_tx, executor: admin.address, expiry }) }
    catch { out.failed.push({ charter: c.address, error: 'the Charter did not verify on chain 97' }); continue }
    if (!(await maySend(x.lock, 'relay check'))) break
    out.checked += 1
    try {
      await x.altana.grantSession(grantRequestV2(x, c.address, kind, admin, expiry))
      out.failed.push({ charter: c.address, error: 'the grant was not refused: a relay check must never grant (stop and report)' })
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      if (/relay check only: the answer passed/.test(m)) out.passed += 1
      else out.failed.push({ charter: c.address, error: m.replace(/https?:\/\/\S+/g, '<url>').slice(0, 400) })
    }
    x.log('v2_relay_check', { chainId: x.chainId, charter: c.address, kind, agent: admin.agent })
  }
  return out
}
