import { sql } from 'drizzle-orm'
import { isAddress, keccak256, parseAbi, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { signerFromPrivateKey } from '@altananetwork/sdk'
import { chartersDb as db } from '@marque/db'
import { AGENT_FOR_KIND, KIND_BY_CODE, type CharterKind, type ReferenceAgent } from '@marque/charters'
import { networkOf, type AltanaClient } from './sessions.js'
import { deriveSessionKeyV2 } from '@marque/charters/session-key'
import { assertTestnetChain } from './signing-scope.js'
import { STAMP_SQL_FORMAT } from './reconcile.js'
import { maySend, type OperatorLock } from './operator-lock.js'

/**
 * Early revocation of ONE v2 Charter's agent session (orchestrator item B2, 22 Dec 2026), for when a granted session
 * must stop before the Charter ends or expires. It revokes exactly that session's key on KeyStore and nothing else:
 * - it never calls the Charter (no end(), no act(): the Charter stays live and its owner keeps every right);
 * - it unlocks only the one agent admin key that owns the session (Bound for a Range Keeper);
 * - it touches only that Charter's charter_watch_key row, and marks it revoked so no pass grants it again by itself;
 * - the key is derived again from the master for this exact Charter, and must equal the recorded key id and public key
 *   (and the stored session's) before anything is sent; the revoke names that derived public key, not the stored
 *   session object, so it works for an ambiguous grant (held, failed or granting) whose session was never stored;
 * - success is KeyStore's isValidKey(agent, keyId) reading false, never the relay's answer. A key KeyStore already
 *   shows invalid is reported as such (nothing sent), never as a revocation this run made;
 * - for an ambiguous grant (held, failed or granting) an invalid reading is not proof: a relay request from that
 *   attempt may still register the key. Nothing is sent and the row keeps its status (outcome held_unresolved).
 * Chain 97 only. With dryRun it reads and reports, unlocks nothing and needs no master: it checks the recorded key id
 * against the recorded public key, and the check against the key derived from the master runs only in a real run.
 */
const AMBIGUOUS = new Set(['held', 'failed', 'granting'])
export function derivedKey(master: Hex, kind: CharterKind, charter: string): { publicKey: Hex; keyId: Hex } {
  const publicKey = privateKeyToAccount(deriveSessionKeyV2(master, 97, kind, charter)).publicKey
  return { publicKey, keyId: keccak256(publicKey) }
}
const keyStoreAbi = parseAbi(['function isValidKey(address user, bytes32 keyId) view returns (bool)'])
const rowsOf = <T>(r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as T[]
const rowStamp = sql.raw(`to_char(charter_watch_key.updated_at at time zone 'UTC', '${STAMP_SQL_FORMAT}')`)

export interface RevokeOneDeps {
  client: Pick<PublicClient, 'readContract' | 'getChainId'>
  /** Unlocks one agent's admin key; called at most once, and only when a revocation is needed. */
  loadAdmin: (agent: ReferenceAgent) => { key: Hex; address: Address }
  /** A session-only relay client (no watcher wallet). */
  altana: () => Promise<AltanaClient>
  /** Needed for a real run; a dry run is secret-free and never receives it. */
  master?: Hex
  executors: Readonly<Record<ReferenceAgent, string>>
  log: (event: string, data: Record<string, unknown>) => void
  sleep?: (ms: number) => Promise<void>
  dryRun: boolean
  /** The operator lock (./operator-lock.ts): required for a real run, so no revocation overlaps a grant procedure. */
  lock?: Pick<OperatorLock, 'assertHeld' | 'stopping'>
}
export type RevokeOneResult =
  | { outcome: 'revoked'; tx: string | null; keyId: string }
  | { outcome: 'already_invalid'; keyId: string }
  | { outcome: 'held_unresolved'; keyId: string }
  | { outcome: 'still_valid'; tx: string | null; keyId: string }
  | { outcome: 'would_revoke'; keyId: string }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'stopped'; keyId: string }
  | { outcome: 'row_changed'; keyId: string; tx: string | null }

export async function revokeOne(charter: string, only: ReadonlySet<string> | null, d: RevokeOneDeps): Promise<RevokeOneResult> {
  const refuse = (reason: string): RevokeOneResult => { d.log('revoke_one_refused', { charter, reason }); return { outcome: 'refused', reason } }
  if (!isAddress(charter)) return refuse('not a Charter address')
  const target = charter.toLowerCase()
  if (!only || only.size !== 1 || !only.has(target)) return refuse('CHARTERS_ACT_ONLY must name exactly this Charter')
  if (!d.dryRun && !d.lock) return refuse('a real run must hold the operator lock')
  const lock = d.lock ?? { assertHeld: async () => undefined, stopping: () => false }
  await assertTestnetChain(d.client)
  const [row] = rowsOf<{ guard: string; kind: number; agent: ReferenceAgent; wallet_address: string; key_id: string | null; session_public_key: string | null; session: unknown; status: string; version: number; error: string | null; stamp: string }>(await db().execute(sql`
    select guard, kind, agent, wallet_address, key_id, session_public_key, session, status, version, error, ${rowStamp} as stamp from charter_watch_key
    where chain_id = 97 and lower(guard) = ${target}`))
  if (!row) return refuse('no session row for this Charter on chain 97')
  if (row.version !== 2) return refuse('not a v2 session')
  const kind = KIND_BY_CODE[row.kind] as CharterKind | undefined
  if (!kind || AGENT_FOR_KIND[kind] !== row.agent) return refuse('the row\'s kind and agent disagree')
  const agentAddress = d.executors[row.agent]
  if (!agentAddress || row.wallet_address.toLowerCase() !== agentAddress.toLowerCase()) return refuse('the session is not owned by the configured agent executor')
  const ambiguous = AMBIGUOUS.has(row.status)
  if (row.status !== 'registered' && row.status !== 'revoking' && !ambiguous) return refuse(`the row's status (${row.status}) holds no session key`)
  if (row.key_id === null && !ambiguous) return refuse('the row holds no key id')
  if (row.key_id !== null && !/^0x[0-9a-f]{64}$/i.test(row.key_id)) return refuse('the recorded key id is malformed')
  const storedKey = (row.session as { publicKey?: unknown } | null)?.publicKey
  if (storedKey !== undefined && typeof storedKey !== 'string') return refuse('the stored session has no readable public key')
  let keyId: Hex
  let derived: { publicKey: Hex; keyId: Hex } | null = null
  if (d.master) {
    // The key this Charter's session must have, derived again here, independently of what the row recorded.
    derived = derivedKey(d.master, kind, row.guard)
    if (row.key_id !== null && row.key_id.toLowerCase() !== derived.keyId.toLowerCase()) return refuse('the recorded key id is not the key derived for this Charter')
    if (row.session_public_key !== null && row.session_public_key.toLowerCase() !== derived.publicKey.toLowerCase()) return refuse('the recorded public key is not the key derived for this Charter')
    if (typeof storedKey === 'string' && storedKey.toLowerCase() !== derived.publicKey.toLowerCase()) return refuse('the stored session is not for the key derived for this Charter')
    keyId = derived.keyId
  } else {
    if (!d.dryRun) return refuse('a real run needs the master to derive the key')
    // Secret-free dry run: the recorded key id, consistent with the recorded public key and stored session.
    if (row.key_id === null) return refuse('dry run: the row records no key id, and the key can be derived only in a real run')
    if (row.session_public_key !== null && keccak256(row.session_public_key as Hex).toLowerCase() !== row.key_id.toLowerCase()) return refuse('the recorded key id is not the hash of the recorded public key')
    if (typeof storedKey === 'string' && keccak256(storedKey as Hex).toLowerCase() !== row.key_id.toLowerCase()) return refuse('the stored session is not for the recorded key id')
    keyId = row.key_id as Hex
  }
  // Every write names the row exactly as it was read (or as this run's own mark left it): a newer state is never
  // overwritten. A failed, held or granting row's own status and error are kept in the record's error text.
  const asRead = sql`chain_id = 97 and lower(guard) = ${target} and version = 2 and status = ${row.status} and ${rowStamp} = ${row.stamp}`
  const prior = ambiguous ? ` (the row was ${row.status}${row.error ? `: ${row.error}` : ''})` : ''
  const valid = () => d.client.readContract({ address: networkOf(97).keyStore, abi: keyStoreAbi, functionName: 'isValidKey', args: [agentAddress as Address, keyId] })
  d.log('revoke_one_scope', { charter: target, kind, agent: row.agent, keyId, status: row.status, ambiguousGrant: ambiguous })

  if (!(await valid())) {
    if (ambiguous) {
      // Not proof: a relay request from the ambiguous grant may still land. Nothing sent; the row keeps its status.
      d.log('revoke_one_held_unresolved', { charter: target, keyId, status: row.status })
      if (!d.dryRun) await db().execute(sql`update charter_watch_key set last_checked_at = now() where ${asRead}`)
      return { outcome: 'held_unresolved', keyId }
    }
    d.log('revoke_one_already_invalid', { charter: target, keyId })
    if (!d.dryRun) await db().execute(sql`update charter_watch_key set status = 'revoked', key_id = ${keyId}, error = 'early revocation: KeyStore already showed the key invalid, nothing sent', updated_at = now(), last_checked_at = now()
      where ${asRead}`)
    return { outcome: 'already_invalid', keyId }
  }
  if (d.dryRun) { d.log('revoke_one_would_revoke', { charter: target, keyId }); return { outcome: 'would_revoke', keyId } }

  if (!derived) return refuse('a real run needs the master to derive the key')
  const admin = d.loadAdmin(row.agent)
  if (admin.address.toLowerCase() !== agentAddress.toLowerCase()) return refuse('the unlocked key is not the agent executor')
  const altana = await d.altana()
  const signer = signerFromPrivateKey(admin.key)
  // Registering the agent account is a relay request: the lock and then the stop flag first, as before every send.
  if (!(await maySend(lock, 'wallet creation'))) {
    d.log('revoke_one_stopped', { charter: target, keyId, before: 'wallet creation' })
    return { outcome: 'stopped', keyId }
  }
  const wallet = await altana.createWallet({ signer })
  if (wallet.address.toLowerCase() !== admin.address.toLowerCase()) return refuse('the relay wallet is not the agent executor')
  await lock.assertHeld('marking the revocation')
  const [mark] = rowsOf<{ stamp: string }>(await db().execute(sql`update charter_watch_key set status = 'revoking', error = left(${`early revocation in progress${prior}`}, 500), updated_at = clock_timestamp()
    where ${asRead} returning ${rowStamp} as stamp`))
  if (!mark) return refuse('the row changed after it was read: nothing sent')
  const mine = sql`chain_id = 97 and lower(guard) = ${target} and version = 2 and status = 'revoking' and ${rowStamp} = ${mark.stamp}`
  await assertTestnetChain(d.client)
  if (!(await maySend(lock, 'revocation'))) {
    await db().execute(sql`update charter_watch_key set error = left(${`stop requested before the revocation was sent: nothing sent${prior}`}, 500), updated_at = now() where ${mine}`)
    d.log('revoke_one_stopped', { charter: target, keyId })
    return { outcome: 'stopped', keyId }
  }
  // The derived public key, never the stored session object: the SDK revokes by public key.
  const r = await altana.revokeSession({ wallet: { address: admin.address }, signer, session: derived.publicKey, chainId: 97 }) as { transactionHash?: string; status?: string; keyId?: string }
  const tx = r.transactionHash ?? null
  d.log('revoke_one_sent', { charter: target, tx, status: r.status ?? null, relayKeyId: r.keyId ?? null, sameKeyId: r.keyId === undefined ? null : r.keyId.toLowerCase() === keyId.toLowerCase() })
  // KeyStore is the only proof. Read it until it shows the key invalid, for up to about a minute.
  const sleep = d.sleep ?? ((ms: number) => new Promise((res) => setTimeout(res, ms)))
  let still = true
  for (let i = 0; i < 12 && still; i++) { if (i) await sleep(5000); still = await valid() }
  const recorded = rowsOf(await db().execute(sql`update charter_watch_key set status = ${still ? 'revoking' : 'revoked'}, key_id = ${keyId}, revoke_tx = coalesce(${tx}, revoke_tx),
      error = left(${(still ? 'early revocation sent, KeyStore still shows the key' : 'revoked early by the operator') + prior}, 500), updated_at = now(), last_checked_at = now()
    where ${mine} returning guard`)).length === 1
  if (!recorded) { d.log('revoke_one_not_recorded', { charter: target, tx, confirmed: !still }); return { outcome: 'row_changed', keyId, tx } }
  d.log('revoke_one_result', { charter: target, tx, confirmed: !still })
  return still ? { outcome: 'still_valid', tx, keyId } : { outcome: 'revoked', tx, keyId }
}
