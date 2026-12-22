/**
 * The outcome of one charters-keys pass, from the per-chain status it writes (keys-status.json). A pass is ok only when
 * no chain errored and no grant or revoke it attempted failed. Process success is not grant success: a grant counts
 * only once KeyStore shows the key (keysOnceV2 and sessionsOnce record anything less as failed).
 */
interface PassPart { granted?: number; revoked?: number; failed?: unknown[] }
export interface KeysOutcome { ok: boolean; granted: number; revoked: number; failed: number; chainErrors: number; chains: number }

export function passOutcome(status: Record<string, unknown>): KeysOutcome {
  const out: KeysOutcome = { ok: true, granted: 0, revoked: 0, failed: 0, chainErrors: 0, chains: 0 }
  for (const [key, value] of Object.entries(status)) {
    if (!/^\d+$/.test(key)) continue // 'at' and other non-chain fields
    out.chains += 1
    const v = (value ?? {}) as { error?: unknown; v1?: PassPart | null; v2?: PassPart | null }
    if (v.error !== undefined) { out.chainErrors += 1; continue }
    for (const part of [v.v1, v.v2]) {
      if (!part) continue
      out.granted += part.granted ?? 0
      out.revoked += part.revoked ?? 0
      out.failed += Array.isArray(part.failed) ? part.failed.length : 0
    }
  }
  out.ok = out.chainErrors === 0 && out.failed === 0
  return out
}
