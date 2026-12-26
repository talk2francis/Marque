import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { chartersDb, closeDb } from '@marque/db'
import { claimV2Grant } from './keys'
import { noticeRunInCi } from '../fixtures/ci-ran'

// Real PostgreSQL (a fixture database whose name starts marque_vnext_fixture_, with charter_watch_key as in
// 0032_charters.sql plus 0033's kind, agent and version): a grant is claimed by one atomic statement, so concurrent
// passes on any host can never both call the relay for the same Charter.
const url = process.env['MARQUE_INTEGRATION_DB']
const enabled = !!url && /^marque_vnext_fixture_/.test(new URL(url).pathname.slice(1))
const CHARTER = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const BOUND = `0x${'b'.repeat(40)}`
const AT = '2026-12-11T16:40:02.123456Z'
// The claim answers with its own stamp (the row's new updated_at, which fences every later write of that grant) or null.
const stamps: string[] = []
const claim = async (reconciled: Array<{ charter: string; at: string }> = []) => {
  const stamp = await claimV2Grant({ chainId: 97, charter: CHARTER, wallet: BOUND, expiresAt: new Date('2027-01-09T00:00:00Z'), kindCode: 4, agent: 'bound', reconciled })
  if (stamp !== null) stamps.push(stamp)
  return stamp !== null
}
const row = async () => ((await chartersDb().execute(sql`select status, error, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at from charter_watch_key where chain_id = 97 and guard = ${CHARTER}`)) as unknown as Array<{ status: string; error: string | null; at: string }>)[0]
const seed = (status: string) => chartersDb().execute(sql`insert into charter_watch_key (chain_id, guard, wallet_address, expiry, status, kind, agent, version, error, updated_at)
  values (97, ${CHARTER}, ${BOUND}, '2027-01-09T00:00:00Z', ${status}, 4, 'bound', 2, 'relay code 300 (the 11 Dec attempt)', ${AT}::timestamptz)`)

describe.skipIf(!enabled)('a grant is claimed once, atomically, in PostgreSQL', () => {
  beforeAll(() => { process.env['CHARTERS_DATABASE_URL'] = url; process.env['CHARTERS_PGPOOL_MAX'] = '20' })
  afterAll(async () => { await closeDb() })
  noticeRunInCi('grant-claim.integration.test.ts', url)
  beforeEach(async () => { await chartersDb().execute(sql`delete from charter_watch_key where guard = ${CHARTER}`) })

  it('a new Charter: of 30 concurrent passes exactly one claims it', async () => {
    const won = (await Promise.all(Array.from({ length: 30 }, () => claim()))).filter(Boolean)
    expect(won).toHaveLength(1)
    expect((await row())!.status).toBe('granting')
  })

  it('the 11 Dec failed row is never claimed without a record, nor with a stale one', async () => {
    await seed('failed')
    expect(await claim()).toBe(false)
    expect(await claim([{ charter: CHARTER, at: '2026-12-11T16:40:02.123455Z' }])).toBe(false)
    expect(await row()).toMatchObject({ status: 'failed', at: AT, error: 'relay code 300 (the 11 Dec attempt)' }) // untouched
  })

  it('a record for exactly its state lets one of 30 concurrent passes claim it, once; the record cannot be reused', async () => {
    await seed('failed')
    const rec = [{ charter: CHARTER, at: AT }]
    const won = (await Promise.all(Array.from({ length: 30 }, () => claim(rec)))).filter(Boolean)
    expect(won).toHaveLength(1)
    const after = (await row())!
    expect(after.status).toBe('granting')
    expect(after.at).not.toBe(AT)
    // The grant then fails ambiguously and the row is failed again by hand: the old record no longer matches its state.
    await chartersDb().execute(sql`update charter_watch_key set status = 'failed' where guard = ${CHARTER}`)
    expect(await claim(rec)).toBe(false)
  })

  it.each(['held', 'granting', 'registered', 'revoked', 'none'])('a %s row is never claimed, even with a record', async (status) => {
    await seed(status)
    expect(await claim([{ charter: CHARTER, at: AT }])).toBe(false)
    expect((await row())!.status).toBe(status)
  })

  it('the stamp a claim answers with is exactly the claimed row\'s updated_at', async () => {
    stamps.length = 0
    expect(await claim()).toBe(true)
    expect(stamps).toHaveLength(1)
    expect((await row())!.at).toBe(stamps[0])
  })
})
