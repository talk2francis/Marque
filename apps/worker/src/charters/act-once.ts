import { sql, type SQL } from 'drizzle-orm'
import { isAddress, parseAbi, type Address, type PublicClient } from 'viem'

/**
 * Persistent one-action containment (orchestrator item B3, 22 Dec 2026). A time window ("grant, allow 30 minutes,
 * revoke") is not a one-action guarantee: a second pass, a backup that supersedes a slow agent, a receipt that arrives
 * late, or a restart that forgets what was sent can each produce a second action inside the window.
 *
 *   CHARTERS_ACT_ONCE=<Charter>@<actions on chain before>@<since, ISO UTC>
 *
 * With it set, this process may start at most ONE attempt on that Charter, ever, and only while the chain still shows
 * the stated action count. Two independent stops, both persistent:
 * - the database: the attempt row is inserted only if no attempt on that Charter was prepared since <since>, in any
 *   status (a failed, dropped, superseded or never-sent attempt still counts: it may have been broadcast). The check is
 *   inside the INSERT itself, and the open-attempt unique index (0032_charters.sql) stops a concurrent second insert;
 * - the chain: the Charter's own actions() counter must still equal <actions on chain before>, read at the latest
 *   block before every attempt. An action that landed late, by any sender, ends the budget even if the database row
 *   was lost.
 * A restart re-reads both, so it changes nothing. The budget is renewed only by a new, explicit setting.
 * Every other Charter is refused outright, and so is the v1 watch's acting path.
 */
export interface ActOnce { charter: string; baseline: bigint; since: string }
const actionsAbi = parseAbi(['function actions() view returns (uint256)'])

export function parseActOnce(raw: string | undefined): ActOnce | null {
  if (raw === undefined) return null
  const parts = raw.trim().split('@')
  if (parts.length !== 3) throw new Error('CHARTERS_ACT_ONCE must be <Charter>@<actions before>@<since ISO UTC>')
  const [charter, baseline, since] = parts as [string, string, string]
  if (!isAddress(charter)) throw new Error('CHARTERS_ACT_ONCE does not start with a Charter address')
  if (!/^\d{1,6}$/.test(baseline)) throw new Error('CHARTERS_ACT_ONCE actions-before is not a whole number')
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(since) || !Number.isFinite(Date.parse(since))) throw new Error('CHARTERS_ACT_ONCE since is not an ISO UTC time like 2026-12-23T10:00:00Z')
  return { charter: charter.toLowerCase(), baseline: BigInt(baseline), since }
}

let cached: { raw: string | undefined; value: ActOnce | null } | null = null
export function actOnce(): ActOnce | null {
  const raw = process.env['CHARTERS_ACT_ONCE']
  if (!cached || cached.raw !== raw) cached = { raw, value: parseActOnce(raw) }
  return cached.value
}

/** With a one-action budget, CHARTERS_ACT_ONLY must name that Charter and nothing else. */
export function assertActOnceScope(once: ActOnce | null, only: ReadonlySet<string> | null): void {
  if (!once) return
  if (!only || only.size !== 1 || !only.has(once.charter)) throw new Error('CHARTERS_ACT_ONCE needs CHARTERS_ACT_ONLY to name exactly the same Charter')
}

/** Null when the chain still shows the stated action count; otherwise why the budget is spent or unknown. */
export async function actOnceChainRefusal(client: Pick<PublicClient, 'readContract'>, once: ActOnce, charter: string): Promise<string | null> {
  if (charter.toLowerCase() !== once.charter) return 'not the Charter of the one-action budget'
  const n = await client.readContract({ address: charter as Address, abi: actionsAbi, functionName: 'actions' }).catch(() => null)
  if (n === null) return 'the Charter action count could not be read'
  if (n !== once.baseline) return `the Charter shows ${n} actions on chain, the budget allows acting only at ${once.baseline}`
  return null
}

/** The condition appended to the attempt INSERT ... SELECT: no attempt on this Charter prepared since the budget start. */
export function actOnceInsertGuard(chainId: number, charter: string, once: ActOnce | null): SQL {
  if (!once) return sql``
  return sql` and not exists (select 1 from charter_attempt p where p.chain_id = ${chainId}::int and p.address = ${charter.toLowerCase()} and p.prepared_at >= ${once.since}::timestamptz)`
}

/**
 * The attempt INSERT used by the v2 watch: one statement, so the one-action check and the insert cannot be separated.
 * Returns no row when the budget is spent; throws on the open-attempt unique index when another attempt is open.
 */
export function attemptInsert(x: { chainId: number; charter: string; path: string; sender: string; leaseSeconds: number; once: ActOnce | null }): SQL {
  return sql`insert into charter_attempt (chain_id, address, path, status, sender, lease_until)
    select ${x.chainId}::int, ${x.charter.toLowerCase()}::text, ${x.path}::text, 'prepared', ${x.sender.toLowerCase()}::text, now() + make_interval(secs => ${x.leaseSeconds}::int)
    where true${actOnceInsertGuard(x.chainId, x.charter, x.once)} returning id`
}
