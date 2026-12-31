import { sql, type SQL } from 'drizzle-orm'
import { chartersDb } from '@marque/db'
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
 * - the database: the attempt row is claimed only if no attempt on that Charter was prepared since <since>, in any
 *   status (a failed, dropped, superseded or never-sent attempt still counts: it may have been broadcast). The claim is
 *   one transaction holding a per-Charter advisory lock, so a second worker's check runs only after the first
 *   worker's insert committed, even when that first attempt has already closed (a check inside a lone INSERT would
 *   use a snapshot taken before the first insert committed, and the open-attempt index would no longer stop it);
 * - the chain: the Charter's own actions() counter must still equal <actions on chain before>, read at the latest
 *   block before every attempt. An action that landed late, by any sender, ends the budget even if the database row
 *   was lost.
 * A restart re-reads both, so it changes nothing. The budget is renewed only by a new, explicit setting.
 * Every other Charter is refused outright, and so is the v1 watch's acting path.
 */
export interface ActOnce { charter: string; baseline: bigint; since: string }
/** The chain a one-action budget may run on (the Charter recovery is testnet only). */
export const ACT_ONCE_CHAIN = 97
const actionsAbi = parseAbi(['function actions() view returns (uint256)'])

export function parseActOnce(raw: string | undefined, now = Date.now()): ActOnce | null {
  if (raw === undefined) return null
  const parts = raw.trim().split('@')
  if (parts.length !== 3) throw new Error('CHARTERS_ACT_ONCE must be <Charter>@<actions before>@<since ISO UTC>')
  const [charter, baseline, since] = parts as [string, string, string]
  if (!isAddress(charter)) throw new Error('CHARTERS_ACT_ONCE does not start with a Charter address')
  if (!/^\d{1,6}$/.test(baseline)) throw new Error('CHARTERS_ACT_ONCE actions-before is not a whole number')
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(since) || !Number.isFinite(Date.parse(since))) throw new Error('CHARTERS_ACT_ONCE since is not an ISO UTC time like 2026-12-23T10:00:00Z')
  // A budget that starts in the future would ignore an attempt made before it starts: refuse it.
  if (Date.parse(since) > now) throw new Error('CHARTERS_ACT_ONCE since is in the future')
  return { charter: charter.toLowerCase(), baseline: BigInt(baseline), since }
}

let cached: { raw: string | undefined; value: ActOnce | null } | null = null
export function actOnce(): ActOnce | null {
  const raw = process.env['CHARTERS_ACT_ONCE']
  if (!cached || cached.raw !== raw) cached = { raw, value: parseActOnce(raw) }
  return cached.value
}

/**
 * The kinds a one-action budget may act on (31 Dec 2026: one action on each replacement Charter, one run per Charter).
 * Yield Sweep is never one of them: it is left untouched.
 */
export const ACT_ONCE_KINDS = { loan: 'KIND_LOAN_GUARD', grid: 'KIND_GRID_BAND', range: 'KIND_RANGE_KEEPER' } as const
export type ActOnceKind = keyof typeof ACT_ONCE_KINDS
const KIND_LABEL: Record<ActOnceKind, string> = { loan: 'Loan Guard', grid: 'Grid Band', range: 'Range Keeper' }
const isActOnceKind = (k: string): k is ActOnceKind => Object.prototype.hasOwnProperty.call(ACT_ONCE_KINDS, k)

/**
 * With a one-action budget the worker runs on chain 97 only, acts on exactly one kind (Loan Guard, Grid Band or Range
 * Keeper, never Yield Sweep), and CHARTERS_ACT_ONLY names that one Charter and nothing else. Returns the kind.
 */
export function assertActOnceScope(once: ActOnce | null, only: ReadonlySet<string> | null, scope?: { chains: readonly number[]; v2Kinds: ReadonlySet<string> }): ActOnceKind | null {
  if (!once) return null
  if (!only || only.size !== 1 || !only.has(once.charter)) throw new Error('CHARTERS_ACT_ONCE needs CHARTERS_ACT_ONLY to name exactly the same Charter')
  if (!scope) return null
  if (scope.chains.length !== 1 || scope.chains[0] !== ACT_ONCE_CHAIN) throw new Error('CHARTERS_ACT_ONCE runs on chain 97 only')
  const [kind] = [...scope.v2Kinds]
  if (scope.v2Kinds.size !== 1 || kind === undefined || !isActOnceKind(kind)) throw new Error('CHARTERS_ACT_ONCE needs CHARTERS_V2_KINDS set to exactly one of loan, grid or range')
  return kind
}

const kindAbi = parseAbi(['function kind() view returns (uint8)', 'function KIND_LOAN_GUARD() view returns (uint8)', 'function KIND_GRID_BAND() view returns (uint8)', 'function KIND_RANGE_KEEPER() view returns (uint8)'])
/** Null when the budget's Charter is of the configured kind on chain 97, read from the Charter itself. */
export async function actOnceKindRefusal(client: Pick<PublicClient, 'readContract' | 'getChainId'>, once: ActOnce, kind: ActOnceKind): Promise<string | null> {
  if (!isActOnceKind(kind)) return 'the one-action budget kind is not loan, grid or range'
  if ((await client.getChainId().catch(() => null)) !== ACT_ONCE_CHAIN) return 'the RPC is not chain 97'
  const read = (fn: 'kind' | (typeof ACT_ONCE_KINDS)[ActOnceKind]) => client.readContract({ address: once.charter as Address, abi: kindAbi, functionName: fn }).catch(() => null)
  const [onChain, expected] = await Promise.all([read('kind'), read(ACT_ONCE_KINDS[kind])])
  if (onChain === null || expected === null) return 'the Charter kind could not be read'
  return onChain === expected ? null : `the budget Charter is not a ${KIND_LABEL[kind]}`
}

/** Null when the chain still shows the stated action count; otherwise why the budget is spent or unknown. */
export async function actOnceChainRefusal(client: Pick<PublicClient, 'readContract'>, once: ActOnce, charter: string, chainId: number, kind: string, allowed: string | undefined): Promise<string | null> {
  if (chainId !== ACT_ONCE_CHAIN) return 'not chain 97'
  if (allowed === undefined || !isActOnceKind(allowed)) return 'the worker does not act on exactly one of loan, grid or range'
  if (kind !== allowed) return `not a ${KIND_LABEL[allowed]}`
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

const rowsOf = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Array<{ id: string }>
/**
 * The one-action claim: one transaction that takes a per-Charter advisory lock, then inserts the attempt only if none
 * was prepared since the budget start. Returns the attempt id, or null when the budget is spent. Throws (as the plain
 * insert does) when another attempt on the Charter is open. `beforeCommit` exists for the concurrency test only.
 */
export async function claimAttempt(x: { chainId: number; charter: string; path: string; sender: string; leaseSeconds: number; once: ActOnce; beforeCommit?: () => Promise<void> }): Promise<string | null> {
  return chartersDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`marque-charter-act-once:${x.chainId}:${x.charter.toLowerCase()}`}::text, 0))`)
    const [row] = rowsOf(await tx.execute(attemptInsert(x)))
    await x.beforeCommit?.()
    return row?.id ?? null
  })
}
