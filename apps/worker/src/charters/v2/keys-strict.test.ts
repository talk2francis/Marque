import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { EXECUTORS } from '@marque/charters'

// Offline: database, relay and KeyStore are stubs; the session key derivation is real. What is tested is how a grant
// pass treats an unverified, mismatched or ambiguous relay answer, and how a held key is revoked.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const MASTER = `0x${'6'.repeat(64)}` as const
const dialect = new PgDialect()
const m = vi.hoisted(() => ({ writes: [] as Array<{ sql: string; params: unknown[] }>, revokeRows: [] as unknown[] }))
vi.mock('@marque/db', () => ({
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q)
      const text = sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('select c.address, c.kind')) return { rows: m.revokeRows.length ? [] : [{ address: RANGE, kind: 4, executors: [EXECUTORS.bound], created_tx: `0x${'a'.repeat(64)}`, expires_at: new Date(Date.now() + 86_400_000).toISOString(), key_status: null }] }
      if (text.startsWith('select k.guard')) return { rows: m.revokeRows }
      m.writes.push({ sql: text, params })
      return { rows: [] }
    },
  }),
}))
vi.mock('../signing-scope.js', async (original) => ({ ...(await original<typeof import('../signing-scope.js')>()), signingFloor: () => '0', checkTestnetCharter: vi.fn(async () => undefined) }))
import { derivedSessionKey, keysOnceV2 } from './keys'

const derived = derivedSessionKey(MASTER, 97, 'range', RANGE)
function run(opts: { strict: boolean; grant: () => Promise<unknown>; keyStore: boolean[] }) {
  const altana = {
    grantSession: vi.fn(opts.grant),
    registerSessionKey: vi.fn(async () => ({})),
    revokeSession: vi.fn(async (_o: Record<string, unknown>) => ({ status: 'revoked', transactionHash: `0x${'e'.repeat(64)}`, callsId: 'c' })),
  }
  const client = { readContract: vi.fn(async () => (opts.keyStore.length > 1 ? opts.keyStore.shift()! : opts.keyStore[0]!)), getChainId: async () => 97 }
  const pass = keysOnceV2({
    client: client as never, altana: altana as never, chainId: 97, master: MASTER,
    admins: new Map([['bound', { agent: 'bound', key: `0x${'3'.repeat(64)}`, address: EXECUTORS.bound }]]), altanaKinds: new Set(['range']),
    dryRun: false, log: () => undefined, strict: opts.strict,
  })
  return { pass, altana }
}
const lastStatus = () => { const w = [...m.writes].reverse().find((x) => x.sql.startsWith('update charter_watch_key set')); return w?.params }
const grantOf = (publicKey: string) => async () => ({ publicKey, transactionHash: `0x${'f'.repeat(64)}`, permissions: {}, expiry: 0 })
vi.mock('@altananetwork/sdk', async (original) => ({ ...(await original<typeof import('@altananetwork/sdk')>()), serializeSession: () => ({ stub: true }) }))

describe('the expected-grant pass never retries or registers by fallback', () => {
  beforeEach(() => { m.writes = []; m.revokeRows = [] })

  it('ambiguous (the relay call threw): held with the derived key id, KeyStore read reported, no fallback, no failed row to retry', async () => {
    const x = run({ strict: true, grant: async () => { throw new Error('relay timeout') }, keyStore: [true] })
    const out = await x.pass
    expect(out.failed).toEqual([expect.objectContaining({ step: 'grant_ambiguous' })])
    expect(x.altana.registerSessionKey).not.toHaveBeenCalled()
    const p = lastStatus()!
    expect(p).toContain(derived.keyId)
    expect(String(p.find((v) => typeof v === 'string' && v.startsWith('ambiguous')))).toMatch(/KeyStore shows the key: true/)
    expect(m.writes.some((w) => w.sql.includes("status = 'failed'"))).toBe(false) // 'failed' is what the grant queue retries
  })

  it('granted but KeyStore does not show the key: held, and registerSessionKey is never called', async () => {
    const x = run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [false] })
    const out = await x.pass
    expect(out.granted).toBe(0)
    expect(x.altana.registerSessionKey).not.toHaveBeenCalled()
    expect(lastStatus()).toContain('held')
  })

  it('granted a key that is not the one derived for this Charter: held as a mismatch, never registered', async () => {
    const x = run({ strict: true, grant: grantOf(`0x04${'1'.repeat(128)}`), keyStore: [true] })
    const out = await x.pass
    expect(out.failed).toEqual([expect.objectContaining({ step: 'session_key_mismatch' })])
    expect(out.granted).toBe(0)
    expect(x.altana.registerSessionKey).not.toHaveBeenCalled()
  })

  it('the derived key, shown on KeyStore: granted and registered', async () => {
    const x = run({ strict: true, grant: grantOf(derived.publicKey), keyStore: [true] })
    expect(await x.pass).toMatchObject({ granted: 1, grantedCharters: [RANGE], failed: [] })
  })

  it('normal passes keep the fallback registration, but never for a key that is not the derived one', async () => {
    const a = run({ strict: false, grant: grantOf(derived.publicKey), keyStore: [false, true] })
    expect(await a.pass).toMatchObject({ granted: 1 })
    expect(a.altana.registerSessionKey).toHaveBeenCalledTimes(1)
    const b = run({ strict: false, grant: grantOf(`0x04${'1'.repeat(128)}`), keyStore: [false] })
    await b.pass
    expect(b.altana.registerSessionKey).not.toHaveBeenCalled()
  })

  it('a held key with no stored session is revoked by its derived public key when its Charter ends', async () => {
    m.revokeRows = [{ guard: RANGE, kind: 4, agent: 'bound', session: null, key_id: null }]
    const x = run({ strict: false, grant: async () => ({}), keyStore: [true, false] })
    const out = await x.pass
    expect(x.altana.revokeSession).toHaveBeenCalledTimes(1)
    expect(x.altana.revokeSession.mock.calls[0]?.[0]).toMatchObject({ session: derived.publicKey, chainId: 97 })
    expect(out.revoked).toBe(1)
  })
})
