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
 * row is never deleted or reset by it. A grant may then claim the row only while its updated_at still equals the
 * recorded one, so one record allows exactly one new attempt.
 */
export const RECONCILE_DIR = 'reconciliations'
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
  evidence: {
    altanaConfirmation: string
    /** KeyStore's reading of the recorded key id, when the row recorded one; null when it recorded none. */
    keyStore: { keyId: string; valid: boolean; block: string } | null
  }
  recordedAt: string
}

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

export function parseRecord(raw: unknown): ReconciliationRecord | null {
  const r = raw as Partial<ReconciliationRecord> | null
  if (!r || r.version !== 1 || r.chainId !== 97 || r.kind !== 'range' || r.priorStatus !== 'failed') return null
  if (typeof r.charter !== 'string' || !isAddress(r.charter) || typeof r.priorUpdatedAt !== 'string' || !STAMP.test(r.priorUpdatedAt)) return null
  if (!r.evidence || typeof r.evidence.altanaConfirmation !== 'string' || r.evidence.altanaConfirmation.trim().length < 10) return null
  if (r.evidence.keyStore && r.evidence.keyStore.valid !== false) return null
  if (!r.snapshot || typeof r.snapshot !== 'object') return null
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
