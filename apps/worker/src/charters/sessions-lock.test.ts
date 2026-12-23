import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

// Offline: database, relay and KeyStore are stubs. What is tested is that the legacy v1 (Keel) session pass cannot
// bypass the operator lock, never reads or writes a v2 row (a Range Keeper's included), honours a stop that arrives
// during a lock check, and never writes a result over a row that moved on.
const GUARD = '0x2e442016810f4af8264ec3840a308f8dd997d125'
const KEEL = `0x${'a'.repeat(40)}` as const
const MASTER = `0x${'6'.repeat(64)}` as const
const dialect = new PgDialect()
const m = vi.hoisted(() => ({ writes: [] as Array<{ sql: string; params: unknown[] }>, reads: [] as string[], grant: true, revoke: false, moved: false }))
vi.mock('@marque/db', () => ({
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q)
      const text = sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('select g.address')) { m.reads.push(text); return { rows: m.grant ? [{ address: GUARD, created_tx: `0x${'a'.repeat(64)}`, expires_at: new Date(Date.now() + 86_400_000).toISOString() }] : [] } }
      if (text.startsWith('select k.guard')) { m.reads.push(text); return { rows: m.revoke ? [{ guard: GUARD, session: { stub: true }, key_id: `0x${'1'.repeat(64)}`, status: 'registered' }] : [] } }
      m.writes.push({ sql: text, params })
      if (m.moved && !text.startsWith('insert')) return { rows: [] }
      if (text.includes(' as stamp')) return { rows: [{ stamp: '2026-12-23T10:00:00.000001Z' }] }
      if (text.includes('returning guard')) return { rows: [{ guard: GUARD }] }
      return { rows: [] }
    },
  }),
}))
vi.mock('./signing-scope.js', async (original) => ({ ...(await original<typeof import('./signing-scope.js')>()), signingFloor: () => '0', checkTestnetCharter: vi.fn(async () => undefined) }))
vi.mock('@altananetwork/sdk', async (original) => ({ ...(await original<typeof import('@altananetwork/sdk')>()), serializeSession: () => ({ stub: true }), deserializeSession: () => ({ stub: true }) }))
import { sessionsOnce } from './sessions'

function run(o: { stopAt?: string; withLock?: boolean; keyStore?: boolean[] } = {}) {
  const steps: string[] = []
  let stopping = false
  const lock = { assertHeld: vi.fn(async (step: string) => { steps.push(step); if (step === o.stopAt) { await Promise.resolve(); stopping = true } }), stopping: () => stopping }
  const altana = {
    grantSession: vi.fn(async () => ({ publicKey: `0x04${'2'.repeat(128)}`, transactionHash: `0x${'f'.repeat(64)}` })),
    registerSessionKey: vi.fn(async () => ({})),
    revokeSession: vi.fn(async () => ({ transactionHash: `0x${'e'.repeat(64)}` })),
  }
  const ks = [...(o.keyStore ?? [true])]
  const client = { readContract: vi.fn(async () => (ks.length > 1 ? ks.shift()! : ks[0]!)), getChainId: async () => 97 }
  const pass = sessionsOnce(client as never, altana as never, 97, { key: `0x${'3'.repeat(64)}`, address: KEEL, master: MASTER }, { dryRun: false, log: () => undefined, ...(o.withLock === false ? {} : { lock }) })
  return { pass, altana, steps }
}

describe('the legacy v1 session pass under the operator lock', () => {
  beforeEach(() => { m.writes = []; m.reads = []; m.grant = true; m.revoke = false; m.moved = false })

  it('a real pass without the operator lock is refused before any read, write or relay call', async () => {
    const x = run({ withLock: false })
    await expect(x.pass).rejects.toThrow('a v1 session pass that may call the relay must hold the operator lock')
    expect(m.reads).toEqual([])
    expect(m.writes).toEqual([])
    expect(x.altana.grantSession).not.toHaveBeenCalled()
  })

  it('reads and writes only v1 rows: its queues, claim and result never take, change or revoke a v2 row', async () => {
    m.revoke = true
    const x = run({ keyStore: [true, true, false] })
    await x.pass
    expect(m.reads).toHaveLength(2)
    expect(m.reads[0]).toContain('k.version = 1 and k.status = \'failed\'')
    expect(m.reads[1]).toContain('k.version = 1 and k.status in (\'registered\', \'revoking\')')
    const [claim, ...rest] = m.writes
    expect(claim!.sql).toContain('where charter_watch_key.version = 1 and charter_watch_key.status = \'failed\'')
    for (const w of rest) expect(w.sql).toMatch(/and version = 1 and status = /)
    expect(x.steps).toEqual(['v1 claim', 'v1 relay submission', 'v1 revocation mark', 'v1 revocation'])
  })

  it('a stop arriving during the lock check before the grant: no request made, the claimed row says so', async () => {
    const x = run({ stopAt: 'v1 relay submission' })
    const out = await x.pass
    expect(x.altana.grantSession).not.toHaveBeenCalled()
    expect(out.failed).toEqual([expect.objectContaining({ step: 'stopped_before_send' })])
    expect(m.writes.at(-1)!.sql).toMatch(/status = 'failed', error = 'claimed, but a stop was requested before the relay was called: no request sent'.* and version = 1 and status = \$\d+ and to_char/)
  })

  it('a stop arriving during the lock check before a revocation: nothing sent', async () => {
    m.grant = false; m.revoke = true
    const x = run({ stopAt: 'v1 revocation' })
    const out = await x.pass
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(out.failed).toEqual([expect.objectContaining({ step: 'stopped_before_revoke' })])
  })

  it('a grant result whose row moved on while the request was in flight is not written', async () => {
    m.moved = true
    const x = run({ keyStore: [true] })
    const out = await x.pass
    expect(x.altana.grantSession).toHaveBeenCalledTimes(1)
    expect(out.granted).toBe(0)
    expect(out.failed).toEqual([expect.objectContaining({ step: 'result_not_recorded' })])
  })
})
