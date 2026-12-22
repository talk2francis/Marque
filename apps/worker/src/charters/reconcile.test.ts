import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { parseRecord, readReconciled, writeRecord, RECONCILE_DIR, type ReconciliationRecord } from './reconcile'
import { expectGrantRefusal } from './keys-outcome'

// Offline: the database and KeyStore are stubs; the record files are real (a temporary Charters folder).
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const BOUND = `0x${'b'.repeat(40)}`
const AT = '2026-12-11T16:40:02.123456Z'
const dialect = new PgDialect()
const m = vi.hoisted(() => ({ charter: null as Record<string, unknown> | null, key: null as Record<string, unknown> | null, writes: [] as string[] }))
vi.mock('@marque/db', () => ({
  closeDb: vi.fn(async () => undefined),
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const text = dialect.sqlToQuery(q).sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('select kind, final')) return { rows: m.charter ? [m.charter] : [] }
      if (text.startsWith('select chain_id, guard')) return { rows: m.key ? [m.key] : [] }
      m.writes.push(text)
      return { rows: [] }
    },
  }),
}))
vi.mock('./signing-scope.js', async (original) => ({ ...(await original<typeof import('./signing-scope.js')>()), assertTestnetChain: vi.fn(async () => undefined) }))

const record = (over: Partial<ReconciliationRecord> = {}): ReconciliationRecord => ({
  version: 1, chainId: 97, charter: RANGE, kind: 'range', priorStatus: 'failed', priorUpdatedAt: AT, snapshot: { status: 'failed', error: 'relay code 300' },
  evidence: { altanaConfirmation: 'Altana support, 23 Dec 2026: the 11 Dec request was rejected in simulation and is final', keyStore: null }, recordedAt: '2026-12-23T10:00:00.000Z', ...over,
})

describe('a reconciliation record is complete, write-once and read key-free', () => {
  it('accepts only a complete chain 97 Range record with Altana confirmation and no valid KeyStore reading', () => {
    expect(parseRecord(record())).toMatchObject({ charter: RANGE, priorUpdatedAt: AT })
    expect(parseRecord(record({ chainId: 56 as 97 }))).toBeNull()
    expect(parseRecord(record({ kind: 'loan' as 'range' }))).toBeNull()
    expect(parseRecord(record({ priorStatus: 'held' as 'failed' }))).toBeNull()
    expect(parseRecord(record({ priorUpdatedAt: '2026-12-11T16:40:02Z' }))).toBeNull() // microseconds, or it can match a later state
    expect(parseRecord(record({ evidence: { altanaConfirmation: 'ok', keyStore: null } }))).toBeNull()
    expect(parseRecord(record({ evidence: { altanaConfirmation: 'Altana confirmed it is final', keyStore: { keyId: `0x${'1'.repeat(64)}`, valid: true, block: '1' } } }))).toBeNull()
  })

  it('is written once (O_EXCL, mode 600) and never overwritten; an unreadable file reconciles nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'charters-'))
    const { path, sha256 } = writeRecord(dir, record())
    expect(sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(() => writeRecord(dir, record({ recordedAt: '2026-12-24T00:00:00.000Z' }))).toThrow(/EEXIST/)
    writeFileSync(join(dir, RECONCILE_DIR, 'junk.json'), '{not json')
    writeFileSync(join(dir, RECONCILE_DIR, 'incomplete.json'), JSON.stringify(record({ evidence: { altanaConfirmation: '', keyStore: null } })))
    expect(readReconciled(dir)).toEqual([{ charter: RANGE, at: AT }])
    expect(readReconciled(join(dir, 'missing'))).toEqual([])
  })
})

describe('expected-grant mode takes over an earlier key row only through a matching record', () => {
  const pending = (keyStatus: string | null, keyUpdatedAt: string | null) => [{ chainId: 97, v1Grants: 0, v1Revokes: 0, v2Revokes: 0, grants: [{ address: RANGE, keyStatus, keyUpdatedAt, wantsSession: true }] }]
  const only = new Set([RANGE])
  it('a failed row with no record, a stale record, or a held row is refused; a record for exactly its state is allowed', () => {
    expect(expectGrantRefusal({ chains: [97], only, pending: pending('failed', AT) })).toMatch(/no reconciliation record/)
    expect(expectGrantRefusal({ chains: [97], only, pending: pending('failed', '2026-12-22T09:00:00.000000Z'), reconciled: [{ charter: RANGE, at: AT }] })).toMatch(/no reconciliation record/)
    expect(expectGrantRefusal({ chains: [97], only, pending: pending('held', AT), reconciled: [{ charter: RANGE, at: AT }] })).toMatch(/no reconciliation record/)
    expect(expectGrantRefusal({ chains: [97], only, pending: pending('failed', AT), reconciled: [{ charter: RANGE, at: AT }] })).toBeNull()
    expect(expectGrantRefusal({ chains: [97], only, pending: pending(null, null) })).toBeNull()
  })
})

describe('charters-reconcile records one failed Range grant, secret-free, changing no database row', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'charters-'))
    process.env['CHARTERS_DIR'] = dir
    delete process.env['CHARTERS_SESSION_MASTER']
    m.writes = []
    m.charter = { kind: 4, final: true, ended_at: null, expires_at: new Date(Date.now() + 10 * 86_400_000).toISOString() }
    m.key = { chain_id: 97, guard: RANGE, wallet_address: BOUND, session_public_key: null, key_id: null, session_stored: false, expiry: '2027-01-09T00:00:00Z', grant_tx: null, revoke_tx: null, registered: false, status: 'failed', error: 'relay code 300', kind: 4, agent: 'bound', version: 2, last_checked_at: null, updated_at_utc: AT }
  })
  afterEach(() => { delete process.env['CHARTERS_DIR']; delete process.env['CHARTERS_SESSION_MASTER'] })
  const load = async () => { vi.resetModules(); return (await import('../charters-reconcile')).reconcileOne }
  const client = (valid = false) => ({ getChainId: async () => 97, getBlockNumber: async () => 149_950_000n, readContract: vi.fn(async () => valid) })
  const CONFIRM = 'Altana support, 23 Dec 2026: the 11 Dec request is final'
  const held = { assertHeld: vi.fn(async (_step: string) => undefined) }

  it('previews without writing anything, then records once with the full row snapshot and the confirmation', async () => {
    const reconcileOne = await load()
    const p = await reconcileOne(RANGE, new Set([RANGE]), undefined, false, { client: client() as never, bound: BOUND })
    expect(p).toMatchObject({ outcome: 'preview', record: { priorUpdatedAt: AT, snapshot: { status: 'failed', error: 'relay code 300', updated_at: AT } } })
    expect(() => readdirSync(join(dir, RECONCILE_DIR))).toThrow()
    const r = await reconcileOne(RANGE, new Set([RANGE]), CONFIRM, true, { client: client() as never, bound: BOUND, lock: held })
    expect(r.outcome).toBe('recorded')
    expect(held.assertHeld.mock.calls.map((c) => c[0])).toEqual(['reading the key row', 'writing the record'])
    const saved = JSON.parse(readFileSync((r as { path: string }).path, 'utf8'))
    expect(saved).toMatchObject({ chainId: 97, charter: RANGE, priorStatus: 'failed', priorUpdatedAt: AT, evidence: { altanaConfirmation: CONFIRM, keyStore: null } })
    expect(saved.snapshot).not.toHaveProperty('session')
    expect(m.writes).toEqual([]) // no database row changed, deleted or reset
    await expect(reconcileOne(RANGE, new Set([RANGE]), CONFIRM, true, { client: client() as never, bound: BOUND, lock: held })).rejects.toThrow(/EEXIST/)
  })

  it('refuses: master in the environment, no confirmation for --write, another Charter, a held or registered row, a valid recorded key', async () => {
    const reconcileOne = await load()
    const go = (over: { only?: Set<string>; confirm?: string; write?: boolean; valid?: boolean } = {}) =>
      reconcileOne(RANGE, over.only ?? new Set([RANGE]), over.confirm ?? CONFIRM, over.write ?? true, { client: client(over.valid) as never, bound: BOUND, lock: held })
    process.env['CHARTERS_SESSION_MASTER'] = `0x${'6'.repeat(64)}`
    expect(await go()).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(/secret-free/) })
    delete process.env['CHARTERS_SESSION_MASTER']
    expect(await go({ confirm: '' })).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(/altana-confirmation/) })
    expect(await go({ only: new Set([BOUND]) })).toMatchObject({ outcome: 'refused' })
    m.key = { ...m.key!, status: 'held' }
    expect(await go()).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(/held/) })
    m.key = { ...m.key!, status: 'failed', key_id: `0x${'1'.repeat(64)}` }
    expect(await go({ valid: true })).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(/landed/) })
    m.charter = { ...m.charter!, kind: 1 }
    expect(await go()).toMatchObject({ outcome: 'refused', reason: 'not a Range Keeper' })
    mkdirSync(join(dir, RECONCILE_DIR), { recursive: true })
    expect(readdirSync(join(dir, RECONCILE_DIR))).toEqual([])
    expect(m.writes).toEqual([])
  })

  it('--write never runs without the operator lock, and writes no record once the lock is lost', async () => {
    const reconcileOne = await load()
    expect(await reconcileOne(RANGE, new Set([RANGE]), CONFIRM, true, { client: client() as never, bound: BOUND }))
      .toMatchObject({ outcome: 'refused', reason: '--write must hold the operator lock' })
    let calls = 0
    const losing = { assertHeld: vi.fn(async (step: string) => { calls += 1; if (calls === 2) throw new Error(`the operator lock is no longer held (before ${step})`) }) }
    await expect(reconcileOne(RANGE, new Set([RANGE]), CONFIRM, true, { client: client() as never, bound: BOUND, lock: losing })).rejects.toThrow(/writing the record/)
    expect(() => readdirSync(join(dir, RECONCILE_DIR))).toThrow() // no record folder, no record
    expect(m.writes).toEqual([])
  })
})
