/**
 * The outcome of one charters-keys pass, from the per-chain status it writes (keys-status.json). A pass is ok only when
 * no chain errored and no grant or revoke it attempted failed. Process success is not grant success: a grant counts
 * only once KeyStore shows the key (keysOnceV2 and sessionsOnce record anything less as failed).
 */
interface PassPart { granted?: number; revoked?: number; failed?: unknown[]; grantedCharters?: unknown[] }
export interface KeysOutcome {
  ok: boolean; granted: number; revoked: number; failed: number; chainErrors: number; chains: number
  /** The Charters whose session this pass granted and KeyStore shows (lowercase). */
  grantedCharters: string[]
  /** True when the key-free read found nothing to do and no key was unlocked: the pass did no work. */
  idle: boolean
  dryRun: boolean
}

export function passOutcome(status: Record<string, unknown>, opts: { idle?: boolean; dryRun?: boolean } = {}): KeysOutcome {
  const out: KeysOutcome = { ok: true, granted: 0, revoked: 0, failed: 0, chainErrors: 0, chains: 0, grantedCharters: [], idle: opts.idle ?? false, dryRun: opts.dryRun ?? false }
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
      if (Array.isArray(part.grantedCharters)) out.grantedCharters.push(...part.grantedCharters.map((c) => String(c).toLowerCase()))
    }
  }
  out.ok = out.chainErrors === 0 && out.failed === 0
  return out
}

/**
 * CHARTERS_KEYS_EXPECT=grant: the pass is run to grant exactly the Charters in CHARTERS_ACT_ONLY. Its exit status then
 * says whether that happened, so an idle pass, a dry run, a pass that granted something else or only some of them can
 * never read as the one successful grant. Exit 0 only when the pass was ok, not idle, not a dry run, and the granted set
 * equals the allowlist; 2 when the pass failed; 3 when it was ok but the expectation was not met.
 * Unset: 0 when ok (an idle pass is ok), 2 otherwise, as before.
 */
export function exitCodeFor(outcome: KeysOutcome, expect: string | undefined, only: ReadonlySet<string>): { code: 0 | 2 | 3; reason: string } {
  if (!outcome.ok) return { code: 2, reason: 'a grant, revoke or chain failed' }
  if (expect === undefined || expect === '') return { code: 0, reason: outcome.idle ? 'idle: nothing to do' : 'ok' }
  if (expect !== 'grant') return { code: 3, reason: 'CHARTERS_KEYS_EXPECT is not grant' }
  if (outcome.idle) return { code: 3, reason: 'idle: nothing was granted' }
  if (outcome.dryRun) return { code: 3, reason: 'dry run: nothing was granted' }
  const want = [...only].map((a) => a.toLowerCase()).sort()
  const got = [...outcome.grantedCharters].sort()
  if (want.length === 0) return { code: 3, reason: 'CHARTERS_ACT_ONLY is none: nothing can be granted' }
  if (got.length !== want.length || got.some((a, i) => a !== want[i])) return { code: 3, reason: `granted ${got.length} of the ${want.length} expected, or another Charter` }
  return { code: 0, reason: 'granted exactly the expected Charters' }
}

/**
 * The expected-grant preflight, decided from the key-free queue read before any key is unlocked or any relay is
 * called: the pass may only be a first grant of exactly the allowlisted Charters on chain 97. Anything else (another
 * chain, v1 work, a revocation, another Charter, a retry of an earlier attempt, a Charter that would get no session)
 * refuses the pass with no side effect. Null when the pass may go ahead.
 */
export function expectGrantRefusal(x: {
  chains: readonly number[]; only: ReadonlySet<string>
  pending: ReadonlyArray<{ chainId: number; v1Grants: number; v1Revokes: number; v2Revokes: number; grants: ReadonlyArray<{ address: string; keyStatus: string | null; keyUpdatedAt?: string | null; wantsSession: boolean }> }>
  /** Failed grants an operator reconciled (reconcile.ts): the only earlier key rows a first grant may take over. */
  reconciled?: ReadonlyArray<{ charter: string; at: string }>
}): string | null {
  if (x.chains.length !== 1 || x.chains[0] !== 97) return 'expected-grant mode runs on chain 97 only'
  if (x.only.size === 0) return 'CHARTERS_ACT_ONLY is none: nothing can be granted'
  const p = x.pending.find((w) => w.chainId === 97)
  if (!p || x.pending.length !== 1) return 'the queue read does not cover exactly chain 97'
  if (p.v1Grants + p.v1Revokes > 0) return 'v1 work is queued'
  if (p.v2Revokes > 0) return 'a revocation is queued'
  const want = [...x.only].map((a) => a.toLowerCase()).sort()
  const got = p.grants.map((g) => g.address).sort()
  if (got.length !== want.length || got.some((a, i) => a !== want[i])) return `the grant queue holds ${got.length} Charter(s), not exactly the ${want.length} allowlisted`
  const isReconciled = (g: { address: string; keyStatus: string | null; keyUpdatedAt?: string | null }) =>
    g.keyStatus === 'failed' && (x.reconciled ?? []).some((r) => r.charter.toLowerCase() === g.address && r.at === g.keyUpdatedAt)
  if (p.grants.some((g) => g.keyStatus !== null && !isReconciled(g))) return 'a Charter already has a key row (an earlier attempt) with no reconciliation record for its current state: never retried automatically'
  if (p.grants.some((g) => !g.wantsSession)) return 'a Charter would get no session (kind not in CHARTERS_ALTANA_KINDS, or its agent is not a named executor)'
  return null
}
