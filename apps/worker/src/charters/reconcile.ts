import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isAddress } from 'viem'
import { PROOF_MAX_AGE_MS, protocolProofProblems, type ProtocolProof } from './protocol-proof.js'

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
// The protocol proof lives in ./protocol-proof.ts (revised 26 Dec 2026 to fail closed); re-exported for the command.
export { ALTANA_TESTNET_PROXY, ALTANA_TESTNET_RELAY, PROOF_MAX_AGE_MS, protocolProofProblems, type ProtocolProof } from './protocol-proof.js'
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

/** The facts a protocol proof was checked against, from the record itself: the row's error and wallet, the Charter. */
const proofContext = (r: Pick<ReconciliationRecord, 'charter' | 'snapshot' | 'priorUpdatedAt'>, recordedAt: string) =>
  ({ error: r.snapshot['error'], charter: r.charter, wallet: String(r.snapshot['wallet_address'] ?? ''), priorUpdatedAt: r.priorUpdatedAt, recordedAt })

export function parseRecord(raw: unknown): ReconciliationRecord | null {
  const r = raw as Partial<ReconciliationRecord> | null
  if (!r || r.version !== 1 || r.chainId !== 97 || r.kind !== 'range' || r.priorStatus !== 'failed') return null
  if (typeof r.charter !== 'string' || !isAddress(r.charter) || typeof r.priorUpdatedAt !== 'string' || !STAMP.test(r.priorUpdatedAt)) return null
  if (!r.evidence || !r.snapshot || typeof r.snapshot !== 'object' || typeof r.recordedAt !== 'string') return null
  const confirmed = r.evidence.altanaConfirmation !== undefined, proved = r.evidence.protocolProof !== undefined
  if (confirmed === proved) return null // exactly one kind of evidence
  if (confirmed && (typeof r.evidence.altanaConfirmation !== 'string' || r.evidence.altanaConfirmation.trim().length < 10)) return null
  if (proved && protocolProofProblems(r.evidence.protocolProof, proofContext(r as ReconciliationRecord, r.recordedAt)).length) return null
  if (r.evidence.keyStore && r.evidence.keyStore.valid !== false) return null
  return { ...r, charter: r.charter.toLowerCase() } as ReconciliationRecord
}

/** A reconciled row: the Charter and the row's recorded updated_at; with a protocol proof, what revalidation needs. */
export interface ReconciledRow { charter: string; at: string; proof?: { wallet: string; error: unknown }; validUntil?: string }

/** The reconciled (charter, priorUpdatedAt) pairs for chain 97, read key-free from the Charters folder. */
export function readReconciled(dir: string): ReconciledRow[] {
  let names: string[] = []
  try { names = readdirSync(join(dir, RECONCILE_DIR)).filter((n) => n.endsWith('.json')) } catch { return [] }
  const out: ReconciledRow[] = []
  for (const n of names.sort()) {
    try {
      const rec = parseRecord(JSON.parse(readFileSync(join(dir, RECONCILE_DIR, n), 'utf8')))
      if (rec) out.push({ charter: rec.charter, at: rec.priorUpdatedAt, ...(rec.evidence.protocolProof ? { proof: { wallet: String(rec.snapshot['wallet_address']), error: rec.snapshot['error'] } } : {}) })
    } catch { /* an unreadable record reconciles nothing */ }
  }
  return out
}

/**
 * Before a grant may claim a row on a protocol proof, the proof is read again, fresh, and must still hold in full
 * (orchestrator, 26 Dec 2026): a record proved at one time is not taken as proof later. A record whose fresh proof
 * cannot be read or has any problem reconciles nothing in this pass; the record file is kept as written.
 */
export async function revalidateReconciled(rows: readonly ReconciledRow[], collect: ((wallet: string, charter: string) => Promise<ProtocolProof>) | null, log: (event: string, data: Record<string, unknown>) => void, now: () => Date = () => new Date()): Promise<ReconciledRow[]> {
  const kept: ReconciledRow[] = []
  for (const r of rows) {
    if (!r.proof) { kept.push(r); continue }
    let problems: string[]
    try {
      if (!collect) throw new Error('no relay reader in this pass')
      const fresh = await collect(r.proof.wallet, r.charter)
      problems = protocolProofProblems(fresh, { error: r.proof.error, charter: r.charter, wallet: r.proof.wallet, priorUpdatedAt: r.at, recordedAt: now().toISOString() })
    } catch (e) { problems = [`the fresh proof could not be read: ${e instanceof Error ? e.message.slice(0, 120) : 'error'}`] }
    if (problems.length) log('reconciliation_not_revalidated', { charter: r.charter, at: r.at, problems })
    else {
      const validUntil = new Date(now().getTime() + PROOF_MAX_AGE_MS).toISOString()
      log('reconciliation_revalidated', { charter: r.charter, at: r.at, validUntil })
      kept.push({ ...r, validUntil })
    }
  }
  return kept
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
