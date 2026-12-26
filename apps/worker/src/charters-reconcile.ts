/**
 * charters-reconcile: record, once, that ONE earlier failed Range Keeper grant on chain 97 is final, so that exactly one
 * new expected-grant attempt may take over its key row (charters/reconcile.ts). It is secret-free and changes no
 * database row: it reads the row and the Charter, optionally reads KeyStore for a recorded key id, and writes a
 * write-once record file in the Charters folder. Without --write it only previews.
 *
 *   CHARTERS_ACT_ONLY=<the Charter>  CHARTERS_DATABASE_URL=<its own credential, never read from charters.env>
 *   node --import tsx src/charters-reconcile.ts --charter 0x7D18…Ed57 --altana-confirmation "<who confirmed, when, what>" [--write]
 *   node --import tsx src/charters-reconcile.ts --charter 0x7D18…Ed57 --protocol-proof [--write]
 *
 * --protocol-proof (26 Dec 2026, revised the same day to fail closed) replaces Altana's confirmation with a proof this
 * command reads itself (charters/protocol-proof.ts): the Bound wallet on chain 97 at one pinned block, read by two RPCs on
 * different hosts that must agree (nonce, pending nonce, code, KeyStore keys, the block's hash and time), and the Altana
 * testnet relay's own answers to its read methods: the complete request history (oldest first, shown to end), each
 * request's own status, and the kept EIP-7702 authorization. Any answer that is unavailable, partial or malformed
 * refuses it; "no authorization" is never inferred from an error. It is recorded only when protocolProofProblems finds
 * nothing: this row's own attempt is in the history (status 300, signed for this Charter's act(), timed with the
 * failed row), every request is final with a deadline passed by the pinned block's time, none is cross-chain, and the
 * kept set-up cannot be applied on chain 97. What it cannot establish is kept in the record's unknowns. Only a sha256
 * of the relay's answers is kept, never a signature. The two kinds of evidence never combine: give exactly one. A key
 * pass reads the proof again, fresh, before a claim may use the record (charters/reconcile.ts revalidateReconciled).
 *
 * Refuses (exit 4) unless: chain 97 only; CHARTERS_ACT_ONLY names exactly this Charter; no session master in the
 * environment; the Charter is a final, live (not ended, not expiring within a day) Range Keeper; its key row is v2,
 * status failed, owned by the configured Bound executor; any recorded key id reads invalid on KeyStore; and, for
 * --write, Altana's confirmation or a complete protocol proof is given. Exit 5 preview only; 0 recorded (path and sha256 printed); 1 other error.
 *
 * --write holds the operator lock (charters/operator-lock.ts) from before it reads the key row until its record is
 * written, so no key pass can be anywhere in its grant procedure meanwhile; if another procedure holds it, nothing is
 * read or written (exit 4). A preview takes no lock and writes nothing.
 */
import { sql } from 'drizzle-orm'
import { createPublicClient, fallback, isAddress, parseAbi, type Address, type Hex, type PublicClient } from 'viem'
import { bscTestnet } from 'viem/chains'
import { chartersDb as db, closeDb } from '@marque/db'
import { KIND_BY_CODE } from '@marque/charters'
import { requireActAllowlist } from './charters/act-allowlist.js'
import { networkOf } from './charters/sessions.js'
import { STAMP_SQL_FORMAT, writeRecord, type ReconciliationRecord } from './charters/reconcile.js'
import { protocolProofProblems, type ProtocolProof } from './charters/protocol-proof.js'
import { proofCollector } from './charters/proof-sources.js'
import { assertTestnetChain, assertTestnetEndpoints, signingExecutors, signingFloor, testnetReceiptTransport } from './charters/signing-scope.js'
import { acquireOperatorLock, type OperatorLock } from './charters/operator-lock.js'

const DIR = process.env['CHARTERS_DIR'] ?? '/root/.marque/charters'
const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined }
const RPC97 = ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545']
const keyStoreAbi = parseAbi(['function isValidKey(address user, bytes32 keyId) view returns (bool)', 'function getKeys(address user) view returns (bytes32[])'])
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), worker: 'charters-reconcile', event, ...data }))
const rowsOf = <T>(r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as T[]

export interface ReconcileDeps {
  client: Pick<PublicClient, 'readContract' | 'getChainId' | 'getBlockNumber'>; bound: string; now?: Date
  /** Required for --protocol-proof: reads the proof fresh (charters/proof-sources.ts), throwing ProofUnavailable for any gap. */
  collectProof?: (wallet: string, charter: string) => Promise<ProtocolProof>
  /** Required for --write: the operator lock, re-checked before the row is read and before the record is written. */
  lock?: Pick<OperatorLock, 'assertHeld'>
}
export type ReconcileResult = { outcome: 'refused'; reason: string } | { outcome: 'preview'; record: ReconciliationRecord } | { outcome: 'recorded'; record: ReconciliationRecord; path: string; sha256: string }

export async function reconcileOne(charter: string, only: ReadonlySet<string>, evidence: string | { protocolProof: true } | undefined, write: boolean, d: ReconcileDeps): Promise<ReconcileResult> {
  const proofWanted = typeof evidence === 'object' && evidence !== null && evidence.protocolProof === true
  const confirmation = typeof evidence === 'string' ? evidence : undefined
  const refuse = (reason: string): ReconcileResult => { log('reconcile_refused', { charter, reason }); return { outcome: 'refused', reason } }
  if (!isAddress(charter)) return refuse('not a Charter address')
  const target = charter.toLowerCase()
  if (only.size !== 1 || !only.has(target)) return refuse('CHARTERS_ACT_ONLY must name exactly this Charter')
  if (process.env['CHARTERS_SESSION_MASTER'] !== undefined) return refuse('a session master is in the environment: this command is secret-free')
  if (write && !proofWanted && (!confirmation || confirmation.trim().length < 10)) return refuse('--write needs --altana-confirmation (who confirmed the earlier request is final, and when) or --protocol-proof')
  if (proofWanted && !d.collectProof) return refuse('--protocol-proof needs the chain and relay readers')
  if (write && !d.lock) return refuse('--write must hold the operator lock')
  await assertTestnetChain(d.client)
  if (write) await d.lock!.assertHeld('reading the key row')
  const [c] = rowsOf<{ kind: number; final: boolean; ended_at: string | null; expires_at: string }>(await db().execute(sql`
    select kind, final, ended_at, expires_at from charter_v2 where chain_id = 97 and lower(address) = ${target}`))
  if (!c) return refuse('no Charter with this address on chain 97')
  if (KIND_BY_CODE[c.kind] !== 'range') return refuse('not a Range Keeper')
  if (!c.final || c.ended_at !== null) return refuse('the Charter is not final, or it has ended')
  if (new Date(c.expires_at).getTime() < (d.now ?? new Date()).getTime() + 86_400_000) return refuse('the Charter expires within a day')
  const [k] = rowsOf<Record<string, unknown>>(await db().execute(sql`
    select chain_id, guard, wallet_address, session_public_key, key_id, (session is not null) as session_stored, expiry, grant_tx, revoke_tx, registered,
      status, error, kind, agent, version, last_checked_at, to_char(updated_at at time zone 'UTC', ${STAMP_SQL_FORMAT}) as updated_at_utc
    from charter_watch_key where chain_id = 97 and lower(guard) = ${target}`))
  if (!k) return refuse('no key row for this Charter: a first grant needs no reconciliation')
  if (k['version'] !== 2) return refuse('not a v2 key row')
  if (k['status'] !== 'failed') return refuse(`the key row is ${String(k['status'])}, not failed (a held row is resolved only by KeyStore showing the key)`)
  if (String(k['wallet_address']).toLowerCase() !== d.bound.toLowerCase() || k['agent'] !== 'bound') return refuse('the key row is not owned by the configured Bound executor')
  let keyStore: ReconciliationRecord['evidence']['keyStore'] = null
  if (k['key_id'] !== null) {
    const keyId = String(k['key_id'])
    if (!/^0x[0-9a-fA-F]{64}$/.test(keyId)) return refuse('the recorded key id is malformed')
    const block = await d.client.getBlockNumber()
    const valid = await d.client.readContract({ address: networkOf(97).keyStore, abi: keyStoreAbi, functionName: 'isValidKey', args: [d.bound as Address, keyId as Hex], blockNumber: block })
    keyStore = { keyId, valid, block: block.toString() }
    if (valid) return refuse('KeyStore shows the recorded key valid: the earlier grant landed, revoke or keep it instead')
  }
  const { updated_at_utc: priorUpdatedAt, ...snapshot } = k
  let protocolProof: ProtocolProof | undefined
  if (proofWanted) {
    // Any failure to read it refuses (fail closed): a ProofUnavailable names the gap; anything else is reported as is.
    try { protocolProof = await d.collectProof!(d.bound, target) } catch (e) {
      return refuse(`the protocol proof could not be read completely: ${e instanceof Error ? e.message.slice(0, 200) : 'error'}`)
    }
  }
  const recordedAt = (d.now ?? new Date()).toISOString()
  const record: ReconciliationRecord = {
    version: 1, chainId: 97, charter: target, kind: 'range', priorStatus: 'failed', priorUpdatedAt: String(priorUpdatedAt),
    snapshot: { ...snapshot, updated_at: priorUpdatedAt },
    evidence: protocolProof ? { protocolProof, keyStore } : { altanaConfirmation: (confirmation ?? '').trim(), keyStore }, recordedAt,
  }
  const problems = protocolProof ? protocolProofProblems(protocolProof, { error: k['error'], charter: target, wallet: String(k['wallet_address']), priorUpdatedAt: String(priorUpdatedAt), recordedAt }) : []
  if (!write) { log('reconcile_preview', { record, ...(protocolProof ? { proofProblems: problems } : {}) }); return { outcome: 'preview', record } }
  if (problems.length) return refuse(`the protocol proof does not show the earlier attempt is final: ${problems.join('; ')}`)
  await d.lock!.assertHeld('writing the record')
  const { path, sha256 } = writeRecord(DIR, record)
  log('reconcile_recorded', { path, sha256, charter: target, priorUpdatedAt: record.priorUpdatedAt })
  return { outcome: 'recorded', record, path, sha256 }
}

async function main() {
  if ((process.env['CHARTERS_CHAINS'] ?? '97') !== '97') throw new Error('charters-reconcile runs on chain 97 only')
  if (!process.env['CHARTERS_DATABASE_URL']?.trim()) throw new Error('CHARTERS_DATABASE_URL must be in the environment (charters.env is never opened)')
  const only = requireActAllowlist('charters-reconcile records one reconciliation')
  const configured = (process.env['BSC_TESTNET_RPC'] ?? '').split(',').map((u) => u.trim()).filter(Boolean)
  const urls = [...configured, ...RPC97]
  await assertTestnetEndpoints([...urls, networkOf(97).publicRpcUrl])
  const client = createPublicClient({ chain: bscTestnet, transport: fallback(urls.map((u) => testnetReceiptTransport(u))) }) as PublicClient
  const write = process.argv.includes('--write')
  const proof = process.argv.includes('--protocol-proof'), confirmation = arg('--altana-confirmation')
  if (proof && confirmation !== undefined) throw new Error('--altana-confirmation and --protocol-proof are two kinds of evidence: give exactly one')
  // The proof's readers: two Testnet RPCs on different hosts and the SDK's own Testnet relay (read methods only).
  const collectProof = proof ? await proofCollector(urls) : undefined
  let lock: OperatorLock | null = null
  if (write) {
    lock = await acquireOperatorLock('charters-reconcile', { log })
    if (!lock) {
      await closeDb()
      log('reconcile_outcome', { outcome: 'refused', reason: 'another operator procedure holds the operator lock: nothing was read or written' })
      process.exitCode = 4
      return
    }
  }
  const r = await reconcileOne(arg('--charter') ?? '', only, proof ? { protocolProof: true } : confirmation, write, { client, bound: signingExecutors(signingFloor(97)).bound, ...(lock ? { lock } : {}), ...(collectProof ? { collectProof } : {}) })
    .finally(async () => { await lock?.release() })
  await closeDb()
  log('reconcile_outcome', { outcome: r.outcome, ...(r.outcome === 'recorded' ? { path: r.path, sha256: r.sha256 } : {}), ...(r.outcome === 'refused' ? { reason: r.reason } : {}) })
  process.exitCode = { recorded: 0, preview: 5, refused: 4 }[r.outcome]
}

if (process.argv[1]?.endsWith('charters-reconcile.ts')) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
