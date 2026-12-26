import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isAddress } from 'viem'

/**
 * Reconciliation of an earlier failed grant (orchestrator item 4, 22 Dec 2026). A v2 key row whose grant failed is
 * never retried on its own: an invalid KeyStore reading is not proof that a relay request from that attempt cannot
 * still register the key. It may be granted again only after an operator records, once, why that attempt is final
 * (Altana's confirmation), together with a full snapshot of the row as it stood. The record is a write-once file in
 * the Charters folder (`reconciliations/`, created with O_EXCL, never overwritten or removed by code); the database
 * row is never deleted or reset by it. Since 26 Dec 2026 the evidence may instead be a protocol proof (below), read by
 * the command itself, never Altana's confirmation re-labelled. A grant may then claim the row only while its updated_at still equals the
 * recorded one, so one record allows exactly one new attempt.
 */
export const RECONCILE_DIR = 'reconciliations'
/** The Altana testnet relay (SDK config, 0.9.0 and 1.2.0) and the account proxy its EIP-7702 authorizations delegate to. */
export const ALTANA_TESTNET_RELAY = 'https://testnet-relay.altana.network'
export const ALTANA_TESTNET_PROXY = '0x4f4dde38da9f8abbb96c48ca520b992d4badc3d6'
/** How old the chain and relay readings in a protocol proof may be when the record is written. */
export const PROOF_MAX_AGE_MS = 2 * 60 * 60 * 1000

/**
 * Protocol-level proof that an earlier failed grant is final (orchestrator, 26 Dec 2026), the alternative to Altana's
 * written confirmation. Every field is read by charters-reconcile itself, never typed in: the wallet's chain state at
 * one block, and the relay's own answers to its read methods (wallet_getCallsHistory, wallet_getCallsStatus,
 * wallet_getAuthorization), of which only a sha256 and the facts below are kept (never a signature). It is accepted
 * only when all of these hold, and refused as incomplete otherwise:
 *   - the row's own error is the relay's code 300 (rejected before inclusion, never broadcast: SDK 0.9.0 and 1.2.0);
 *   - the relay reports at least one request for the wallet, no later than the failed row, with status 300; every
 *     request it reports is terminal (300 to 699), so none is in flight or confirmed;
 *   - every signed request (intent) in those requests has a deadline, and every deadline had passed when it was read:
 *     an intent past its deadline cannot be executed by the orchestrator, whoever submits it;
 *   - the wallet has no code, no KeyStore key, and the same latest and pending nonce on chain 97: nothing landed and
 *     nothing is waiting;
 *   - an EIP-7702 authorization the relay kept (wallet set-up, separate from the signed requests: chain id and the
 *     wallet's transaction nonce only, no deadline) delegates to the Altana proxy on chain 0 or 97. It grants no session
 *     and carries no session key; whether it can still be applied is recorded as read.
 */
export interface ProtocolProof {
  relayCode: 300
  chain: { block: string; nonce: number; pendingNonce: number; code: string; keyStoreKeys: number }
  relay: {
    url: string
    readAt: string
    /** sha256 of the relay's exact answers (history, statuses, authorization), which hold signatures and are not kept. */
    answersSha256: string
    requests: Array<{ id: string; status: number; at: number; signed: Array<{ nonce: string; deadline: number }> }>
    authorization: { chainId: number; nonce: number; delegate: string; applicable: boolean } | null
  }
}
export const STAMP_SQL_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'

export interface ReconciliationRecord {
  version: 1
  chainId: 97
  charter: string
  kind: 'range'
  priorStatus: 'failed'
  /** The row's updated_at at microsecond precision, UTC (to_char with STAMP_SQL_FORMAT). */
  priorUpdatedAt: string
  /** Every column of the row as it stood, except the session object (only whether one was stored). */
  snapshot: Record<string, unknown>
  /** Exactly one of altanaConfirmation (Altana's written confirmation) and protocolProof (read by the command itself). */
  evidence: {
    altanaConfirmation?: string
    protocolProof?: ProtocolProof
    /** KeyStore's reading of the recorded key id, when the row recorded one; null when it recorded none. */
    keyStore: { keyId: string; valid: boolean; block: string } | null
  }
  recordedAt: string
}

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/
const int = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

/** Why a protocol proof does not establish that the failed row's attempt is final; empty when it does. */
export function protocolProofProblems(p: ProtocolProof | undefined, ctx: { error: unknown; priorUpdatedAt: string; recordedAt: string }): string[] {
  if (!p || typeof p !== 'object') return ['no protocol proof']
  const out: string[] = []
  const recorded = Date.parse(ctx.recordedAt), prior = Date.parse(ctx.priorUpdatedAt)
  if (p.relayCode !== 300 || typeof ctx.error !== 'string' || !/\brelay code 300\b/.test(ctx.error)) out.push('the failed row does not record the relay\'s code 300')
  const c = p.chain
  if (!c || !/^\d+$/.test(String(c.block)) || !int(c.nonce) || !int(c.pendingNonce) || !int(c.keyStoreKeys) || typeof c.code !== 'string') out.push('the chain reading is incomplete')
  else {
    if (c.pendingNonce !== c.nonce) out.push('the wallet has a transaction waiting (pending nonce differs)')
    if (c.code !== '0x') out.push('the wallet has code on chain 97')
    if (c.keyStoreKeys !== 0) out.push('the wallet has a KeyStore key')
  }
  const r = p.relay
  if (!r || r.url !== ALTANA_TESTNET_RELAY || typeof r.readAt !== 'string' || !ISO.test(r.readAt) || !/^[0-9a-f]{64}$/.test(String(r.answersSha256)) || !Array.isArray(r.requests)) { out.push('the relay reading is incomplete'); return out }
  const read = Date.parse(r.readAt)
  if (!(read <= recorded && recorded - read <= PROOF_MAX_AGE_MS)) out.push('the readings are more than two hours older than the record, or newer than it')
  if (!r.requests.length) out.push('the relay reports no request for the wallet, so no deadline can be shown')
  if (!r.requests.some((q) => q.status === 300 && int(q.at) && q.at * 1000 <= prior)) out.push('no request with status 300 precedes the failed row')
  for (const q of r.requests) {
    if (!(int(q.status) && q.status >= 300 && q.status < 700)) out.push(`request ${String(q.id).slice(0, 12)} is not terminal (status ${String(q.status)})`)
    if (!Array.isArray(q.signed) || !q.signed.length) out.push(`request ${String(q.id).slice(0, 12)} carries no signed request`)
    else for (const i of q.signed) if (!(int(i.deadline) && i.deadline > 0 && i.deadline * 1000 < read)) out.push(`a signed request of ${String(q.id).slice(0, 12)} has no deadline or one not yet passed`)
  }
  const a = r.authorization
  if (a !== null && (typeof a !== 'object' || !(a.chainId === 0 || a.chainId === 97) || !int(a.nonce) || String(a.delegate).toLowerCase() !== ALTANA_TESTNET_PROXY || typeof a.applicable !== 'boolean')) out.push('the kept authorization is not the Altana proxy\'s on chain 0 or 97')
  return out
}

export function parseRecord(raw: unknown): ReconciliationRecord | null {
  const r = raw as Partial<ReconciliationRecord> | null
  if (!r || r.version !== 1 || r.chainId !== 97 || r.kind !== 'range' || r.priorStatus !== 'failed') return null
  if (typeof r.charter !== 'string' || !isAddress(r.charter) || typeof r.priorUpdatedAt !== 'string' || !STAMP.test(r.priorUpdatedAt)) return null
  if (!r.evidence || !r.snapshot || typeof r.snapshot !== 'object' || typeof r.recordedAt !== 'string') return null
  const confirmed = r.evidence.altanaConfirmation !== undefined, proved = r.evidence.protocolProof !== undefined
  if (confirmed === proved) return null // exactly one kind of evidence
  if (confirmed && (typeof r.evidence.altanaConfirmation !== 'string' || r.evidence.altanaConfirmation.trim().length < 10)) return null
  if (proved && protocolProofProblems(r.evidence.protocolProof, { error: r.snapshot['error'], priorUpdatedAt: r.priorUpdatedAt, recordedAt: r.recordedAt }).length) return null
  if (r.evidence.keyStore && r.evidence.keyStore.valid !== false) return null
  return { ...r, charter: r.charter.toLowerCase() } as ReconciliationRecord
}

/** The reconciled (charter, priorUpdatedAt) pairs for chain 97, read key-free from the Charters folder. */
export function readReconciled(dir: string): Array<{ charter: string; at: string }> {
  let names: string[] = []
  try { names = readdirSync(join(dir, RECONCILE_DIR)).filter((n) => n.endsWith('.json')) } catch { return [] }
  const out: Array<{ charter: string; at: string }> = []
  for (const n of names.sort()) {
    try {
      const rec = parseRecord(JSON.parse(readFileSync(join(dir, RECONCILE_DIR, n), 'utf8')))
      if (rec) out.push({ charter: rec.charter, at: rec.priorUpdatedAt })
    } catch { /* an unreadable record reconciles nothing */ }
  }
  return out
}

/** Writes the record once (O_EXCL): refuses if a record for this exact row state already exists. Returns path and sha256. */
export function writeRecord(dir: string, rec: ReconciliationRecord): { path: string; sha256: string } {
  if (!parseRecord(rec)) throw new Error('the reconciliation record is not complete')
  mkdirSync(join(dir, RECONCILE_DIR), { recursive: true, mode: 0o700 })
  const path = join(dir, RECONCILE_DIR, `97-${rec.charter.toLowerCase()}-${rec.priorUpdatedAt.replace(/[:.]/g, '')}.json`)
  const body = `${JSON.stringify(rec, null, 2)}\n`
  writeFileSync(path, body, { flag: 'wx', mode: 0o600 })
  return { path, sha256: createHash('sha256').update(body).digest('hex') }
}
