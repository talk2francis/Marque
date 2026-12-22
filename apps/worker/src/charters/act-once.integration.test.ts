import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { chartersDb, closeDb, raw } from '@marque/db'
import { attemptInsert, claimAttempt, parseActOnce } from './act-once'

// Real PostgreSQL (a fixture database whose name starts marque_vnext_fixture_, with charter_attempt as in
// 0032_charters.sql plus its sender column): the one-action budget is the INSERT itself, not a read before it.
const url = process.env['MARQUE_INTEGRATION_DB']
const enabled = !!url && /^marque_vnext_fixture_/.test(new URL(url).pathname.slice(1))
const CHARTER = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const rowsOf = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Array<{ id: string }>
const insert = (once: ReturnType<typeof parseActOnce>) => chartersDb().execute(attemptInsert({ chainId: 97, charter: CHARTER, path: 'altana', sender: `0x${'b'.repeat(40)}`, leaseSeconds: 90, once }))
const tryInsert = (once: ReturnType<typeof parseActOnce>) => insert(once).then((r) => rowsOf(r).length, () => -1) // -1: refused by the open-attempt index

describe.skipIf(!enabled)('one-action budget in PostgreSQL', () => {
  beforeAll(() => {
    process.env['CHARTERS_DATABASE_URL'] = url; process.env['CHARTERS_PGPOOL_MAX'] = '20'
    // A second, separate pool on the same fixture database (raw()), for a statement that must run on its own connection.
    process.env['DATABASE_URL'] = `${url}${url!.includes('?') ? '&' : '?'}application_name=second-worker`
  })
  afterAll(async () => { await closeDb() })
  beforeEach(async () => { await chartersDb().execute(sql`delete from charter_attempt where address = ${CHARTER}`) })

  it('one attempt, then none: not after it failed, was dropped, superseded or confirmed', async () => {
    const once = parseActOnce(`${CHARTER}@0@2026-12-22T00:00:00Z`)
    expect(await tryInsert(once)).toBe(1)
    for (const status of ['failed', 'superseded', 'confirmed', 'reverted']) {
      await chartersDb().execute(sql`update charter_attempt set status = ${status}, closed_at = now() where address = ${CHARTER}`)
      expect(await tryInsert(once)).toBe(0)
    }
    const [n] = (await chartersDb().execute(sql`select count(*)::int as n from charter_attempt where address = ${CHARTER}`)) as unknown as Array<{ n: number }>
    expect(n!.n).toBe(1)
  })

  it('twenty concurrent inserts on separate connections: exactly one attempt row', async () => {
    const once = parseActOnce(`${CHARTER}@0@2026-12-22T00:00:00Z`)
    const results = await Promise.all(Array.from({ length: 20 }, () => tryInsert(once)))
    expect(results.filter((r) => r === 1)).toHaveLength(1)
    const [n] = (await chartersDb().execute(sql`select count(*)::int as n from charter_attempt where address = ${CHARTER}`)) as unknown as Array<{ n: number }>
    expect(n!.n).toBe(1)
  })

  it('only attempts prepared since the budget start count; without a budget the old behaviour holds', async () => {
    await chartersDb().execute(sql`insert into charter_attempt (chain_id, address, path, status, prepared_at, closed_at, lease_until) values (97, ${CHARTER}, 'backup', 'failed', '2026-12-11T10:00:00Z', '2026-12-11T10:01:00Z', '2026-12-11T10:01:30Z')`)
    expect(await tryInsert(parseActOnce(`${CHARTER}@0@2026-12-22T00:00:00Z`))).toBe(1)
    await chartersDb().execute(sql`update charter_attempt set status = 'failed', closed_at = now() where address = ${CHARTER} and status = 'prepared'`)
    expect(await tryInsert(null)).toBe(1) // no budget: a new attempt once nothing is open
    expect(await tryInsert(null)).toBe(-1) // and the open-attempt index still refuses a second open one
  })

  const SINCE = '2026-12-22T00:00:00Z'
  const claim = (beforeCommit?: () => Promise<void>) => claimAttempt({ chainId: 97, charter: CHARTER, path: 'altana', sender: `0x${'b'.repeat(40)}`, leaseSeconds: 90, once: parseActOnce(`${CHARTER}@0@${SINCE}`)!, beforeCommit })
  const count = async () => ((await chartersDb().execute(sql`select count(*)::int as n from charter_attempt where address = ${CHARTER}`)) as unknown as Array<{ n: number }>)[0]!.n

  it('locked claim: the first attempt closes before the second worker\'s insert completes, and the second is still refused', async () => {
    let second: Promise<string | null> | null = null
    const first = await claim(async () => {
      // Worker A, inside its claim: its attempt has already closed (failed) when worker B starts claiming.
      await chartersDb().execute(sql`update charter_attempt set status = 'failed', closed_at = now() where address = ${CHARTER}`).catch(() => null)
      second = claim()
      await new Promise((r) => setTimeout(r, 400)) // B waits on the lock while A has not committed
    })
    expect(first).not.toBeNull()
    expect(await second).toBeNull()
    expect(await count()).toBe(1)
  })

  it('locked claim: fifty concurrent workers, each closing its attempt at once: exactly one attempt ever', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () => claim().then(async (id) => {
      if (id) await chartersDb().execute(sql`update charter_attempt set status = 'failed', closed_at = now() where id = ${id}::uuid`)
      return id
    }, () => 'refused-by-open-index')))
    expect(results.filter((r) => r !== null && r !== 'refused-by-open-index')).toHaveLength(1)
    expect(await count()).toBe(1)
  })

  it('why the lock is needed: a lone INSERT whose snapshot predates the first commit lets a second attempt in', async () => {
    // B's statement takes its snapshot, then waits; meanwhile A inserts, commits and closes. B's check cannot see A.
    const once = parseActOnce(`${CHARTER}@0@${SINCE}`)!
    const slow = raw()`insert into charter_attempt (chain_id, address, path, status, sender, lease_until)
      select 97, ${CHARTER}::text, 'altana', 'prepared', 'b', now() + interval '90 seconds'
      from (select pg_sleep(1.5)) s
      where not exists (select 1 from charter_attempt p where p.chain_id = 97 and p.address = ${CHARTER} and p.prepared_at >= ${once.since}::timestamptz) returning id`.then((r) => [...r])
    // Wait until PostgreSQL shows B's statement running (its snapshot is taken), then A inserts, commits and closes.
    for (let i = 0; i < 50; i++) {
      const [r] = (await chartersDb().execute(sql`select count(*)::int as n from pg_stat_activity where state = 'active' and query like '%pg_sleep(1.5)%' and pid <> pg_backend_pid()`)) as unknown as Array<{ n: number }>
      if (r!.n > 0) break
      await new Promise((res) => setTimeout(res, 20))
    }
    const a = rowsOf(await insert(once))
    await chartersDb().execute(sql`update charter_attempt set status = 'failed', closed_at = now() where id = ${a[0]!.id}::uuid`)
    const b = await slow
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(1) // the race is real without the lock
    expect(await count()).toBe(2)
  })
})

