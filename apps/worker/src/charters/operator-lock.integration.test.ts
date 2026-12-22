import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { chartersDb, closeDb } from '@marque/db'
import { EXECUTORS } from '@marque/charters'
import { acquireOperatorLock, holdInterrupted, OperatorLockLost, type OperatorLock } from './operator-lock'
import { derivedSessionKey, keysOnceV2, v2GrantQueue } from './v2/keys'

// Real PostgreSQL (a fixture database whose name starts marque_vnext_fixture_, migrated): the lock, its release when a
// process dies, its loss when a connection is cut, and what a restarted pass does with a grant interrupted mid-flight.
// Child processes are real Node processes holding the lock on their own connections, killed with SIGKILL.
const url = process.env['MARQUE_INTEGRATION_DB']
const enabled = !!url && /^marque_vnext_fixture_/.test(new URL(url).pathname.slice(1))
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const OTHER = '0x2e442016810f4af8264ec3840a308f8dd997d125'
const AT = '2026-12-11T16:40:02.123456Z'
const MASTER = `0x${'6'.repeat(64)}` as const
const CHILD = fileURLToPath(new URL('./fixtures/operator-lock-child.ts', import.meta.url))
type Row = { status: string; error: string | null; at: string }
const row = async (charter: string) => ((await chartersDb().execute(sql`select status, error, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
  from charter_watch_key where chain_id = 97 and guard = ${charter}`)) as unknown as Row[])[0]
const holderPids = async () => ((await chartersDb().execute(sql`select l.pid from pg_locks l where l.locktype = 'advisory' and l.granted and l.objsubid = 1
  and l.classid::bigint = ((hashtextextended('marque-charters-operator:grant-procedure'::text, 0) >> 32) & 4294967295)
  and l.objid::bigint = (hashtextextended('marque-charters-operator:grant-procedure'::text, 0) & 4294967295)`)) as unknown as Array<{ pid: number }>).map((r) => r.pid)

function child(args: string[]): Promise<{ proc: ChildProcess; first: string }> {
  const proc = spawn(process.execPath, ['--import', 'tsx', CHILD, ...args], { env: { ...process.env, CHARTERS_PGPOOL_MAX: '2' }, stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise((resolve, reject) => {
    proc.stdout!.once('data', (b: Buffer) => resolve({ proc, first: b.toString().trim() }))
    proc.once('exit', (code) => reject(new Error(`child exited ${code} before reporting`)))
  })
}
const killed = (p: ChildProcess) => new Promise<void>((r) => { if (p.exitCode !== null || p.signalCode !== null) return r(); p.once('exit', () => r()); p.kill('SIGKILL') })
async function acquireSoon(): Promise<OperatorLock> {
  for (let i = 0; i < 100; i++) { const l = await acquireOperatorLock('test'); if (l) return l; await new Promise((r) => setTimeout(r, 50)) }
  throw new Error('the lock was never free')
}

describe.skipIf(!enabled)('the operator lock in PostgreSQL', () => {
  const children: ChildProcess[] = []
  beforeAll(() => { process.env['CHARTERS_DATABASE_URL'] = url; process.env['CHARTERS_PGPOOL_MAX'] = '30'; process.env['CHARTERS_ACT_ONLY'] = RANGE })
  afterAll(async () => { await closeDb(); delete process.env['CHARTERS_ACT_ONLY'] })
  afterEach(async () => { for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) await killed(c) })
  beforeEach(async () => {
    await chartersDb().execute(sql`delete from charter_watch_key where guard in (${RANGE}, ${OTHER})`)
    await chartersDb().execute(sql`delete from charter_v2 where address in (${RANGE}, ${OTHER})`)
  })

  it('is exclusive, and free again once released', async () => {
    const a = await acquireOperatorLock('test')
    expect(a).not.toBeNull()
    expect(await acquireOperatorLock('test')).toBeNull()
    await a!.assertHeld('anything')
    await a!.release()
    const b = await acquireOperatorLock('test')
    expect(b).not.toBeNull()
    await b!.release()
  })

  it('twenty concurrent procedures on separate connections: exactly one holds it', async () => {
    const all = await Promise.all(Array.from({ length: 20 }, () => acquireOperatorLock('test')))
    expect(all.filter(Boolean)).toHaveLength(1)
    await Promise.all(all.map((l) => l?.release()))
  })

  it('another process holds it: refused here until that process is killed; PostgreSQL then frees it (no stale lock)', async () => {
    const c = await child(['lock']); children.push(c.proc)
    expect(c.first).toBe('locked')
    expect(await acquireOperatorLock('test')).toBeNull()
    await killed(c.proc)
    const l = await acquireSoon()
    await l.release()
  }, 30_000)

  it('a second process is refused while one holds it', async () => {
    const l = await acquireOperatorLock('test')
    const c = await child(['lock']).catch((e: Error) => ({ proc: null, first: e.message }))
    expect(c.first).toBe('busy')
    await l!.release()
  }, 30_000)

  it('a cut connection: the holder finds it lost before its next relay step (and by heartbeat), and someone else may take it', async () => {
    const lost: string[] = []
    const a = (await acquireOperatorLock('test', { heartbeatMs: 100, log: (e) => lost.push(e) }))!
    const [pid] = await holderPids()
    await chartersDb().execute(sql`select pg_terminate_backend(${pid}::int)`)
    await vi.waitFor(() => { if (!a.lost()) throw new Error('not yet') }, { timeout: 5000 })
    expect(lost).toContain('operator_lock_lost')
    await expect(a.assertHeld('relay submission')).rejects.toBeInstanceOf(OperatorLockLost)
    const b = await acquireSoon()
    await expect(a.assertHeld('relay submission')).rejects.toBeInstanceOf(OperatorLockLost) // never regained by A
    await b.release(); await a.release()
  }, 30_000)

  it('killed between its claim and its result: the restarted pass holds that row as ambiguous, never regrants it, and leaves the 11 Dec record as it was', async () => {
    await chartersDb().execute(sql`insert into charter_v2 (chain_id, address, kind, factory, owner, params, executors, expires_at, created_block, created_tx, created_at, final)
      values (97, ${RANGE}, 4, ${`0x${'f'.repeat(40)}`}, ${`0x${'e'.repeat(40)}`}, '{}'::jsonb, ${JSON.stringify([EXECUTORS.bound.toLowerCase()])}::jsonb, now() + interval '10 days', 141741561, ${`0x${'a'.repeat(64)}`}, now(), true)`)
    await chartersDb().execute(sql`insert into charter_watch_key (chain_id, guard, wallet_address, expiry, status, kind, agent, version, error, updated_at)
      values (97, ${OTHER}, ${`0x${'b'.repeat(40)}`}, '2027-01-09T00:00:00Z', 'failed', 4, 'bound', 2, 'relay code 300 (the 11 Dec attempt)', ${AT}::timestamptz)`)
    const c = await child(['claim', RANGE]); children.push(c.proc)
    expect(c.first).toBe('claimed')
    expect((await row(RANGE))!.status).toBe('granting')
    await killed(c.proc) // the "relay call" was in flight: whether it lands is unknown

    // Restart: a new pass takes the lock, holds interrupted grants, then runs its grant pass.
    const lock = await acquireSoon()
    expect(await holdInterrupted(lock, [97])).toEqual([{ chainId: 97, charter: RANGE }])
    expect(await row(RANGE)).toMatchObject({ status: 'held', error: expect.stringMatching(/between its claim and its result/) })
    expect(await row(OTHER)).toEqual({ status: 'failed', error: 'relay code 300 (the 11 Dec attempt)', at: AT }) // untouched
    expect(await v2GrantQueue(97)).toEqual([]) // a held row is never queued for a grant
    const altana = { grantSession: vi.fn(), registerSessionKey: vi.fn(), revokeSession: vi.fn() }
    const client = { readContract: vi.fn(async () => false), getChainId: async () => 97 }
    const out = await keysOnceV2({ client: client as never, altana: altana as never, chainId: 97, master: MASTER, admins: new Map([['bound', { agent: 'bound', key: `0x${'3'.repeat(64)}`, address: EXECUTORS.bound }]]),
      altanaKinds: new Set(['range']), dryRun: false, log: () => undefined, strict: true, lock })
    expect(out.granted).toBe(0)
    expect(altana.grantSession).not.toHaveBeenCalled()
    expect(await holdInterrupted(lock, [97])).toEqual([]) // a second restart finds nothing more to hold
    await lock.release()
  }, 30_000)

  it('an ambiguous relay answer, then a restart: held once, never sent again', async () => {
    await chartersDb().execute(sql`insert into charter_v2 (chain_id, address, kind, factory, owner, params, executors, expires_at, created_block, created_tx, created_at, final)
      values (97, ${RANGE}, 4, ${`0x${'f'.repeat(40)}`}, ${`0x${'e'.repeat(40)}`}, '{}'::jsonb, ${JSON.stringify([EXECUTORS.bound.toLowerCase()])}::jsonb, now() + interval '10 days', 141741561, ${`0x${'a'.repeat(64)}`}, now(), true)`)
    const altana = { grantSession: vi.fn(async () => { throw new Error('relay timeout') }), registerSessionKey: vi.fn(), revokeSession: vi.fn() }
    const client = { readContract: vi.fn(async () => false), getChainId: async () => 97 }
    const pass = (lock: OperatorLock) => keysOnceV2({ client: client as never, altana: altana as never, chainId: 97, master: MASTER, admins: new Map([['bound', { agent: 'bound', key: `0x${'3'.repeat(64)}`, address: EXECUTORS.bound }]]),
      altanaKinds: new Set(['range']), dryRun: false, log: () => undefined, strict: true, lock })
    const first = await acquireSoon()
    expect((await pass(first)).failed).toEqual([expect.objectContaining({ step: 'grant_ambiguous' })])
    await first.release()
    expect(await row(RANGE)).toMatchObject({ status: 'held' })
    expect(((await chartersDb().execute(sql`select key_id from charter_watch_key where guard = ${RANGE}`)) as unknown as Array<{ key_id: string }>)[0]!.key_id)
      .toBe(derivedSessionKey(MASTER, 97, 'range', RANGE).keyId)
    const second = await acquireSoon()
    expect(await holdInterrupted(second, [97])).toEqual([])
    await pass(second)
    expect(altana.grantSession).toHaveBeenCalledTimes(1)
    await second.release()
  }, 30_000)

  it('SIGTERM: the step in progress finishes, no further step starts, the lock is released by the process itself', async () => {
    const c = await child(['steps']); children.push(c.proc)
    expect(c.first).toBe('locked')
    let out = ''
    c.proc.stdout!.on('data', (b: Buffer) => { out += b.toString() })
    await vi.waitFor(() => { if (!out.includes('step 1 done')) throw new Error('not yet') }, { timeout: 5000 })
    c.proc.kill('SIGTERM')
    const code = await new Promise<number | null>((r) => c.proc.once('exit', (x) => r(x)))
    expect(code).toBe(0)
    const finished = Number(/stopped after (\d) of 5/.exec(out)?.[1])
    expect(finished).toBeGreaterThanOrEqual(1)
    expect(finished).toBeLessThan(5)
    expect(out).not.toContain(`step ${finished + 1} done`)
    const l = await acquireOperatorLock('test') // free at once: released, not waiting for a dead connection
    expect(l).not.toBeNull()
    await l!.release()
  }, 30_000)
})
