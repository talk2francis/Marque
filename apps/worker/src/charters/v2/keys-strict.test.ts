import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { EXECUTORS } from '@marque/charters'

// Offline: database, relay and KeyStore are stubs; the session key derivation is real. What is tested is how a grant
// pass treats an unverified, mismatched or ambiguous relay answer, and how a held key is revoked.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const MASTER = `0x${'6'.repeat(64)}` as const
const dialect = new PgDialect()
const m = vi.hoisted(() => ({ writes: [] as Array<{ sql: string; params: unknown[] }>, revokeRows: [] as unknown[], claimLost: false, grantQuery: null as null | { sql: string; params: unknown[] } }))
vi.mock('@marque/db', () => ({
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q)
      const text = sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('select c.address, c.kind')) m.grantQuery = { sql: text, params }
      if (text.startsWith('select c.address, c.kind')) return { rows: m.revokeRows.length ? [] : [{ address: RANGE, kind: 4, executors: [EXECUTORS.bound], created_tx: `0x${'a'.repeat(64)}`, expires_at: new Date(Date.now() + 86_400_000).toISOString(), key_status: null }] }
      if (text.startsWith('select k.guard')) return { rows: m.revokeRows }
      m.writes.push({ sql: text, params })
      // The atomic claim returns the row it took; another pass that took it first leaves none.
      if (text.startsWith('insert') && text.includes(' as stamp')) return { rows: m.claimLost ? [] : [{ stamp: '2026-12-23T10:00:00.000001Z' }] }
      // A fenced write (a result, or a revocation mark) finds the row as its own claim or mark left it.
      if (text.includes(' as stamp')) return { rows: [{ stamp: '2026-12-23T10:00:00.000002Z' }] }
      if (text.includes('returning guard')) return { rows: [{ guard: RANGE }] }
      return { rows: [] }
    },
  }),
}))
vi.mock('../signing-scope.js', async (original) => ({ ...(await original<typeof import('../signing-scope.js')>()), signingFloor: () => '0', checkTestnetCharter: vi.fn(async () => undefined) }))
import { derivedSessionKey, keysOnceV2 } from './keys'

const derived = derivedSessionKey(MASTER, 97, 'range', RANGE)
// keyStore: the isValidKey readings in order (the first is the check before any grant); the last one repeats.
function run(opts: { strict: boolean; grant: () => Promise<unknown>; keyStore: boolean[]; reconciled?: Array<{ charter: string; at: string }> }) {
  const altana = {
    grantSession: vi.fn(opts.grant),
    registerSessionKey: vi.fn(async () => ({})),
    revokeSession: vi.fn(async (_o: Record<string, unknown>) => ({ status: 'revoked', transactionHash: `0x${'e'.repeat(64)}`, callsId: 'c' })),
  }
  const client = { readContract: vi.fn(async () => (opts.keyStore.length > 1 ? opts.keyStore.shift()! : opts.keyStore[0]!)), getChainId: async () => 97 }
  const pass = keysOnceV2({
    client: client as never, altana: altana as never, chainId: 97, master: MASTER,
    admins: new Map([['bound', { agent: 'bound', key: `0x${'3'.repeat(64)}`, address: EXECUTORS.bound }]]), altanaKinds: new Set(['range']),
    dryRun: false, lock: { assertHeld: async () => undefined, stopping: () => false }, log: () => undefined, strict: opts.strict, reconciled: opts.reconciled,
  })
  return { pass, altana }
}
const lastStatus = () => { const w = [...m.writes].reverse().find((x) => x.sql.startsWith('update charter_watch_key set')); return w?.params }
const grantOf = (publicKey: string) => async () => ({ publicKey, transactionHash: `0x${'f'.repeat(64)}`, permissions: {}, expiry: 0 })
vi.mock('@altananetwork/sdk', async (original) => ({ ...(await original<typeof import('@altananetwork/sdk')>()), serializeSession: () => ({ stub: true }) }))

describe('the expected-grant pass never retries or registers by fallback', () => {
  beforeEach(() => { m.writes = []; m.revokeRows = []; m.claimLost = false; m.grantQuery = null })

  it('ambiguous (the relay call threw): held with the derived key id, KeyStore read reported, no fallback, no failed row to retry', async () => {
    const x = run({ strict: true, grant: async () => { throw new Error('relay timeout') }, keyStore: [false, true] })
    const out = await x.pass
    expect(out.failed).toEqual([expect.objectContaining({ step: 'grant_ambiguous' })])
    expect(x.altana.registerSessionKey).not.toHaveBeenCalled()
    const p = lastStatus()!
    expect(p).toContain(derived.keyId)
    expect(String(p.find((v) => typeof v === 'string' && v.startsWith('ambiguous')))).toMatch(/KeyStore shows the key: true/)
    expect(m.writes.some((w) => /set status = 'failed'|'failed', /.test(w.sql))).toBe(false) // 'failed' is what the grant queue retries
  })

  it('granted but KeyStore does not show the key: held, and registerSessionKey is never called', async () => {
    const x = run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [false, false] })
    const out = await x.pass
    expect(out.granted).toBe(0)
    expect(x.altana.registerSessionKey).not.toHaveBeenCalled()
    expect(lastStatus()).toContain('held')
  })

  it('granted a key that is not the one derived for this Charter: held as a mismatch, never registered', async () => {
    const x = run({ strict: true, grant: grantOf(`0x04${'1'.repeat(128)}`), keyStore: [false, true] })
    const out = await x.pass
    expect(out.failed).toEqual([expect.objectContaining({ step: 'session_key_mismatch' })])
    expect(out.granted).toBe(0)
    expect(x.altana.registerSessionKey).not.toHaveBeenCalled()
  })

  it('the derived key, shown on KeyStore: granted and registered', async () => {
    const x = run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [false, true] })
    expect(await x.pass).toMatchObject({ granted: 1, grantedCharters: [RANGE], failed: [] })
  })

  it('normal passes keep the fallback registration, but never for a key that is not the derived one', async () => {
    const a = run({ strict: false, grant: grantOf(derived.publicKey), keyStore: [false, false, true] })
    expect(await a.pass).toMatchObject({ granted: 1 })
    expect(a.altana.registerSessionKey).toHaveBeenCalledTimes(1)
    const b = run({ strict: false, grant: grantOf(`0x04${'1'.repeat(128)}`), keyStore: [false, false] })
    await b.pass
    expect(b.altana.registerSessionKey).not.toHaveBeenCalled()
  })

  it('a held key with no stored session is revoked by its derived public key when its Charter ends', async () => {
    m.revokeRows = [{ guard: RANGE, kind: 4, agent: 'bound', session: null, key_id: null, status: 'held' }]
    // held check: valid; then the revoke path reads it valid, sends, and reads it invalid
    const x = run({ strict: false, grant: async () => ({}), keyStore: [true, true, false] })
    const out = await x.pass
    expect(x.altana.revokeSession).toHaveBeenCalledTimes(1)
    expect(x.altana.revokeSession.mock.calls[0]?.[0]).toMatchObject({ session: derived.publicKey, chainId: 97 })
    expect(out.revoked).toBe(1)
  })
})

describe('an ambiguous grant stays held until it is conclusively resolved (orchestrator item 4)', () => {
  beforeEach(() => { m.writes = []; m.revokeRows = []; m.claimLost = false; m.grantQuery = null })

  it('a normal pass holds an ambiguous grant too: never a failed row a later pass would retry', async () => {
    const x = run({ strict: false, grant: async () => { throw new Error('relay code 300') }, keyStore: [false, false] })
    const out = await x.pass
    expect(out).toMatchObject({ granted: 0, held: 1 })
    expect(m.writes.some((w) => /set status = 'failed'|'failed', /.test(w.sql))).toBe(false)
    expect(lastStatus()).toContain(derived.keyId)
  })

  it('a normal pass whose fallback registration still leaves the key unshown: held, not failed', async () => {
    const x = run({ strict: false, grant: grantOf(derived.publicKey), keyStore: [false, false, false] })
    const out = await x.pass
    expect(out).toMatchObject({ granted: 0, held: 1 })
    expect(lastStatus()).toContain('held')
  })

  it('KeyStore already shows the derived key before any grant: held (an earlier request landed), nothing granted or claimed', async () => {
    const x = run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [true] })
    const out = await x.pass
    expect(out).toMatchObject({ granted: 0, held: 1, failed: [expect.objectContaining({ step: 'key_already_valid' })] })
    expect(x.altana.grantSession).not.toHaveBeenCalled()
    expect(m.writes.some((w) => (w.sql.startsWith('insert') && w.sql.includes(' as stamp')))).toBe(false)
    expect(m.writes[0]?.sql).toMatch(/^insert into charter_watch_key .* on conflict \(chain_id, guard\) do update set status = 'held'/)
  })

  it('a held key KeyStore shows invalid is not proof: no revoke sent, status untouched, looked at again next pass', async () => {
    m.revokeRows = [{ guard: RANGE, kind: 4, agent: 'bound', session: null, key_id: null, status: 'held' }]
    const x = run({ strict: false, grant: async () => ({}), keyStore: [false] })
    const out = await x.pass
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(out).toMatchObject({ revoked: 0, held: 1 })
    expect(m.writes.map((w) => w.sql)).toEqual(["update charter_watch_key set last_checked_at = now() where chain_id = $1 and guard = $2 and version = 2 and status = 'held'"])
  })

  it('another pass claimed the row first: this pass grants nothing', async () => {
    m.claimLost = true
    const x = run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [false, true] })
    const out = await x.pass
    expect(out).toMatchObject({ granted: 0, claimLost: 1 })
    expect(x.altana.grantSession).not.toHaveBeenCalled()
  })

  it('the claim takes only a new row or a failed row reconciled at exactly its recorded updated_at', async () => {
    const at = '2026-12-11T16:40:02.123456Z'
    await run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [false, true], reconciled: [{ charter: RANGE, at }] }).pass
    const claim = m.writes.find((w) => (w.sql.startsWith('insert') && w.sql.includes(' as stamp')))!
    expect(claim.sql).toContain("where charter_watch_key.status = 'failed' and (lower(charter_watch_key.guard), to_char(charter_watch_key.updated_at at time zone 'UTC'")
    expect(claim.params).toEqual(expect.arrayContaining([RANGE, at]))
    expect(m.grantQuery!.sql).toContain("k.status = 'failed' and (lower(k.guard), to_char(k.updated_at at time zone 'UTC'")
    m.writes = []
    await run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [false, true] }).pass
    // No record: a failed row can neither enter the queue nor be claimed.
    expect(m.grantQuery!.sql).toContain("(k.status = 'failed' and false)")
    expect(m.writes.find((w) => (w.sql.startsWith('insert') && w.sql.includes(' as stamp')))!.sql).toContain("where charter_watch_key.status = 'failed' and false")
  })
})
