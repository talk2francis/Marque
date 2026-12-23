import { createRequire } from 'node:module'
import { sql } from 'drizzle-orm'
import { chartersDb } from '@marque/db'

/**
 * The operator lock (orchestrator decision, 22 Dec 2026): one exclusive lock held across the WHOLE grant procedure,
 * not only the per-row claim. A key pass (charters-keys) takes it before it reads a reconciliation record or a queue,
 * and holds it through the expected-grant preflight, unlocking the agent keys, creating the relay wallets, the claim,
 * every relay submission (grant, fallback registration, revocation), the KeyStore checks and the final status write.
 * charters-reconcile takes the same lock before it reads the key row and holds it until its record is written, so a
 * record can never appear in the middle of a pass. A second procedure that finds the lock held does nothing at all.
 *
 * Mechanism: a PostgreSQL session advisory lock in the Charters database (the database every grant claims its row
 * in), on a client of its own with exactly one connection (not one borrowed from the pool: a borrowed connection whose
 * backend is killed can leave a query hanging instead of failing). PostgreSQL releases the lock when that connection
 * ends, so a killed process never leaves a stale lock. Because a process can lose its connection and keep running,
 * the holder re-checks, on that connection and within a few seconds, that it still holds the lock before each step
 * that reaches the relay (assertHeld), and a heartbeat re-checks it every few seconds. A check that fails, times out,
 * or runs on a new connection (which never holds the lock) marks it lost for good: every later assertHeld throws and
 * no further relay call is made.
 *
 * Restart: while the lock is held, no other grant pass can be in its procedure, so any v2 key row still marked
 * 'granting' belongs to a pass that ended (killed, crashed, or lost the lock) between its claim and its result. Such a
 * row is ambiguous (its relay request may still land): the new holder marks it 'held' (holdInterrupted), never
 * 'failed' and never removed, so no grant queue takes it again and it stays revocable through its derived key. Only
 * rows of Charters in the holder's own CHARTERS_ACT_ONLY scope are held; others are counted, never modified. Rows in
 * any other state (the 11 Dec failed record included) are not touched.
 *
 * Fenced results: a process can lose the lock while a relay request is in flight, and a new holder may then hold its
 * row. So every write that records a result names the exact row state its own claim made (status and updated_at, to
 * the microsecond) and changes nothing when the row has moved on: a stale process never overwrites a newer held,
 * revoked or reconciled state. What it could not record is logged (transaction hash and key id, never a key).
 *
 * Termination: requestStop() (SIGTERM, SIGINT) lets the step in progress finish, then the pass starts no new claim and
 * makes no further relay submission (maySend checks the stop flag after each lock check, right before the call).
 */
export const OPERATOR_LOCK_NAME = 'marque-charters-operator:grant-procedure'
const LOCK_KEY = sql`hashtextextended(${OPERATOR_LOCK_NAME}::text, 0)`

export type Procedure = 'charters-keys' | 'charters-reconcile' | 'charters-revoke' | 'test'
type LockSql = ReturnType<typeof chartersDb>['$client']
// The same PostgreSQL client @marque/db uses, loaded through @marque/db's own dependency (as ops/signer/db-check.mjs
// does), so the worker declares no new package and the lockfile (inside the MCS code anchor) does not change.
type ClientFactory = (url: string, options: Record<string, unknown>) => LockSql
const postgres = (): ClientFactory => {
  const here = createRequire(import.meta.url)
  return createRequire(here.resolve('@marque/db'))('postgres') as ClientFactory
}
const CHECK_TIMEOUT_MS = 5000
const lockUrl = () => {
  const own = process.env['CHARTERS_DATABASE_URL']
  const url = own && own !== process.env['DATABASE_URL'] ? own : process.env['DATABASE_URL']
  if (!url) throw new Error('no Charters database is configured for the operator lock')
  return url
}
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('timed out')), ms).unref())])

export interface OperatorLock {
  readonly procedure: Procedure
  /** Throws unless this process still holds the lock on its own connection. Call before every relay step. */
  assertHeld(step: string): Promise<void>
  /** True once the lock was found lost (heartbeat or assertHeld). */
  lost(): boolean
  /** Set by requestStop(): finish the current step, start nothing new. */
  stopping(): boolean
  requestStop(reason: string): void
  release(): Promise<void>
}

export class OperatorLockLost extends Error {
  constructor(step: string) { super(`the operator lock is no longer held (before ${step}): nothing further is sent`); this.name = 'OperatorLockLost' }
}

const heldSql = (r: LockSql) => r`select exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
  and l.objsubid = 1 and l.classid::bigint = ((hashtextextended(${OPERATOR_LOCK_NAME}::text, 0) >> 32) & 4294967295)
  and l.objid::bigint = (hashtextextended(${OPERATOR_LOCK_NAME}::text, 0) & 4294967295)) as held`

/** Takes the lock without waiting. Returns null when another procedure holds it (nothing was done). */
export async function acquireOperatorLock(procedure: Procedure, opts: { log?: (e: string, d: Record<string, unknown>) => void; heartbeatMs?: number } = {}): Promise<OperatorLock | null> {
  const log = opts.log ?? (() => undefined)
  const reserved: LockSql = postgres()(lockUrl(), { max: 1, idle_timeout: 0, max_lifetime: null, connect_timeout: 10, onnotice: () => undefined, connection: { application_name: `marque-operator-lock:${procedure}` } })
  const end = () => reserved.end({ timeout: 2 }).catch(() => undefined)
  let ok = false
  try {
    const [r] = await within(reserved`select pg_try_advisory_lock(hashtextextended(${OPERATOR_LOCK_NAME}::text, 0)) as ok`, CHECK_TIMEOUT_MS * 2)
    ok = r?.['ok'] === true
  } catch (e) { await end(); throw e }
  if (!ok) {
    await end()
    // Who holds it, as metadata only (no query text): enough for an operator to see it is a live procedure.
    const holder = await chartersDb().execute(sql`select a.application_name, a.pid, to_char(a.backend_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as since
      from pg_locks l join pg_stat_activity a on a.pid = l.pid where l.locktype = 'advisory' and l.granted and l.objsubid = 1
        and l.classid::bigint = ((${LOCK_KEY} >> 32) & 4294967295) and l.objid::bigint = (${LOCK_KEY} & 4294967295)`).catch(() => [])
    log('operator_lock_busy', { procedure, holder: (holder as unknown as unknown[])[0] ?? null })
    return null
  }
  let isLost = false, isStopping = false, released = false
  const check = async (): Promise<boolean> => {
    if (isLost || released) return false
    try { const [r] = await within(heldSql(reserved), CHECK_TIMEOUT_MS); if (r?.['held'] === true && !isLost) return true } catch { /* gone, or no answer in time */ }
    if (released) return false
    isLost = true
    log('operator_lock_lost', { procedure })
    return false
  }
  const beat = setInterval(() => { void check() }, opts.heartbeatMs ?? 5000)
  beat.unref()
  log('operator_lock_acquired', { procedure })
  return {
    procedure,
    async assertHeld(step: string) { if (!(await check())) throw new OperatorLockLost(step) },
    lost: () => isLost,
    stopping: () => isStopping,
    requestStop(reason: string) { if (!isStopping) { isStopping = true; log('operator_stop_requested', { procedure, reason }) } },
    async release() {
      if (released) return
      clearInterval(beat)
      released = true
      try { if (!isLost) await within(reserved`select pg_advisory_unlock(hashtextextended(${OPERATOR_LOCK_NAME}::text, 0))`, CHECK_TIMEOUT_MS) } catch { /* ends with the connection anyway */ }
      await end()
      log('operator_lock_released', { procedure })
    },
  }
}

/**
 * Re-checks the lock, then the stop flag, and answers whether the caller may make its next external submission.
 * Nothing is awaited between this answer and the call that follows it, so a stop requested while the lock check was
 * in flight is seen here and the submission is not made. Throws OperatorLockLost when the lock is gone.
 */
export async function maySend(lock: Pick<OperatorLock, 'assertHeld' | 'stopping'>, step: string): Promise<boolean> {
  if (lock.stopping()) return false
  await lock.assertHeld(step)
  return !lock.stopping()
}

/**
 * Marks 'held' every v2 'granting' row on these chains whose Charter is in this procedure's authorized scope (its
 * CHARTERS_ACT_ONLY list): under the lock, each is a grant interrupted between its claim and its result, whose relay
 * request may still land. A 'granting' row outside the scope is never modified: it is only counted, so the operator
 * sees it. An empty scope (CHARTERS_ACT_ONLY=none) holds nothing. No row in any other state is touched.
 */
export async function holdInterrupted(lock: OperatorLock, chains: readonly number[], scope: ReadonlySet<string>): Promise<{ held: Array<{ chainId: number; charter: string }>; outsideScope: number }> {
  if (!chains.length) return { held: [], outsideScope: 0 }
  await lock.assertHeld('holding interrupted grants')
  const onChains = sql`version = 2 and status = 'granting' and chain_id in (${sql.join(chains.map((c) => sql`${c}`), sql`, `)})`
  const inScope = scope.size === 0 ? sql`false` : sql`lower(guard) in (${sql.join([...scope].map((a) => sql`${a.toLowerCase()}`), sql`, `)})`
  const rows = scope.size === 0 ? [] : await chartersDb().execute(sql`update charter_watch_key set status = 'held',
      error = left('a grant pass ended or lost the operator lock between its claim and its result: ambiguous, held for review' || coalesce(' (' || error || ')', ''), 500),
      updated_at = now()
    where ${onChains} and ${inScope}
    returning chain_id, guard`)
  const [outside] = (await chartersDb().execute(sql`select count(*)::int as n from charter_watch_key where ${onChains} and not (${inScope})`)) as unknown as Array<{ n: number }>
  return {
    held: (rows as unknown as Array<{ chain_id: number; guard: string }>).map((r) => ({ chainId: Number(r.chain_id), charter: r.guard.toLowerCase() })),
    outsideScope: Number(outside?.n ?? 0),
  }
}

/** SIGTERM and SIGINT ask the holder to stop after the current step; a second signal exits at once. */
export function stopOnSignals(lock: OperatorLock, exitNow: (code: number) => void = (c) => process.exit(c)): () => void {
  const handler = (signal: NodeJS.Signals) => {
    if (lock.stopping()) { exitNow(signal === 'SIGINT' ? 130 : 143); return }
    lock.requestStop(signal)
  }
  process.on('SIGTERM', handler); process.on('SIGINT', handler)
  return () => { process.off('SIGTERM', handler); process.off('SIGINT', handler) }
}
