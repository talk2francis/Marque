import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { chartersDb, closeDb } from '@marque/db'
import { attemptInsert, parseActOnce } from './act-once'

// Real PostgreSQL (a fixture database whose name starts marque_vnext_fixture_, with charter_attempt as in
// 0032_charters.sql plus its sender column): the one-action budget is the INSERT itself, not a read before it.
const url = process.env['MARQUE_INTEGRATION_DB']
const enabled = !!url && /^marque_vnext_fixture_/.test(new URL(url).pathname.slice(1))
const CHARTER = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const rowsOf = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Array<{ id: string }>
const insert = (once: ReturnType<typeof parseActOnce>) => chartersDb().execute(attemptInsert({ chainId: 97, charter: CHARTER, path: 'altana', sender: `0x${'b'.repeat(40)}`, leaseSeconds: 90, once }))
const tryInsert = (once: ReturnType<typeof parseActOnce>) => insert(once).then((r) => rowsOf(r).length, () => -1) // -1: refused by the open-attempt index

describe.skipIf(!enabled)('one-action budget in PostgreSQL', () => {
  beforeAll(() => { process.env['CHARTERS_DATABASE_URL'] = url; process.env['CHARTERS_PGPOOL_MAX'] = '20' })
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
})
