import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { EXECUTORS } from '@marque/charters'

// Offline: database, relay and KeyStore are stubs; the operator lock is a stub whose answers each case sets. What is
// tested is where a grant pass checks the lock, and what it writes and sends when the lock is lost or a stop arrives.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const MASTER = `0x${'6'.repeat(64)}` as const
const dialect = new PgDialect()
const m = vi.hoisted(() => ({ writes: [] as Array<{ sql: string; params: unknown[] }> }))
vi.mock('@marque/db', () => ({
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q)
      const text = sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('select c.address, c.kind')) return { rows: [{ address: RANGE, kind: 4, executors: [EXECUTORS.bound], created_tx: `0x${'a'.repeat(64)}`, expires_at: new Date(Date.now() + 86_400_000).toISOString(), key_status: null }] }
      if (text.startsWith('select k.guard')) return { rows: [] }
      m.writes.push({ sql: text, params })
      return text.startsWith('insert into charter_watch_key') && text.includes("'granting'") ? { rows: [{ guard: RANGE }] } : { rows: [] }
    },
  }),
}))
vi.mock('../signing-scope.js', async (original) => ({ ...(await original<typeof import('../signing-scope.js')>()), signingFloor: () => '0', checkTestnetCharter: vi.fn(async () => undefined) }))
vi.mock('@altananetwork/sdk', async (original) => ({ ...(await original<typeof import('@altananetwork/sdk')>()), serializeSession: () => ({ stub: true }) }))
import { derivedSessionKey, keysOnceV2 } from './keys'
import { OperatorLockLost } from '../operator-lock'

const derived = derivedSessionKey(MASTER, 97, 'range', RANGE)
function run(o: { lostAt?: string; stopping?: boolean; keyStore?: boolean[]; strict?: boolean; withLock?: boolean }) {
  const steps: string[] = []
  const lock = {
    assertHeld: vi.fn(async (step: string) => { steps.push(step); if (step === o.lostAt) throw new OperatorLockLost(step) }),
    stopping: () => o.stopping ?? false,
  }
  const altana = {
    grantSession: vi.fn(async () => ({ publicKey: derived.publicKey, transactionHash: `0x${'f'.repeat(64)}`, permissions: {}, expiry: 0 })),
    registerSessionKey: vi.fn(async () => ({})),
    revokeSession: vi.fn(async () => ({ status: 'revoked' })),
  }
  const ks = [...(o.keyStore ?? [false, true])]
  const client = { readContract: vi.fn(async () => (ks.length > 1 ? ks.shift()! : ks[0]!)), getChainId: async () => 97 }
  const pass = keysOnceV2({
    client: client as never, altana: altana as never, chainId: 97, master: MASTER,
    admins: new Map([['bound', { agent: 'bound', key: `0x${'3'.repeat(64)}`, address: EXECUTORS.bound }]]), altanaKinds: new Set(['range']),
    dryRun: false, log: () => undefined, strict: o.strict ?? true, ...(o.withLock === false ? {} : { lock }),
  })
  return { pass, altana, steps }
}
const statusWrites = () => m.writes.filter((w) => w.sql.startsWith('update charter_watch_key set')).map((w) => w.sql)

describe('a grant pass under the operator lock', () => {
  beforeEach(() => { m.writes = [] })

  it('checks the lock before the claim and before the relay call; with it held, grants once', async () => {
    const x = run({})
    expect(await x.pass).toMatchObject({ granted: 1, failed: [] })
    expect(x.steps).toEqual(['claim', 'relay submission'])
    expect(x.altana.grantSession).toHaveBeenCalledTimes(1)
  })

  it('a pass that may call the relay refuses to start without the lock', async () => {
    await expect(run({ withLock: false }).pass).rejects.toThrow(/must hold the operator lock/)
    expect(m.writes).toEqual([])
  })

  it('lock lost before the claim: nothing claimed, nothing sent', async () => {
    const x = run({ lostAt: 'claim' })
    await expect(x.pass).rejects.toBeInstanceOf(OperatorLockLost)
    expect(m.writes).toEqual([])
    expect(x.altana.grantSession).not.toHaveBeenCalled()
  })

  it('lock lost between the claim and the relay call: no request sent, and the row says exactly that (failed, not retried)', async () => {
    const x = run({ lostAt: 'relay submission' })
    await expect(x.pass).rejects.toBeInstanceOf(OperatorLockLost)
    expect(x.altana.grantSession).not.toHaveBeenCalled()
    expect(statusWrites()).toEqual([expect.stringMatching(/status = 'failed'.*no request sent.*status = 'granting'/)])
  })

  it('lock lost after the relay answered, before a fallback registration: no registration, the row held as ambiguous', async () => {
    const x = run({ lostAt: 'fallback registration', strict: false, keyStore: [false, false] })
    await expect(x.pass).rejects.toBeInstanceOf(OperatorLockLost)
    expect(x.altana.grantSession).toHaveBeenCalledTimes(1)
    expect(x.altana.registerSessionKey).not.toHaveBeenCalled()
    expect(statusWrites().at(-1)).toMatch(/status = 'held'/)
  })

  it('a stop request: the next Charter is not claimed and nothing is sent; the pass reports it, not success', async () => {
    const x = run({ stopping: true })
    const out = await x.pass
    expect(out.failed).toEqual([expect.objectContaining({ step: 'stopped_before_claim' })])
    expect(out.granted).toBe(0)
    expect(x.steps).toEqual([])
    expect(m.writes).toEqual([])
    expect(x.altana.grantSession).not.toHaveBeenCalled()
  })

  it('an ambiguous relay answer under the lock: held, never retried, and the lock was checked before the call', async () => {
    const x = run({ keyStore: [false, true] })
    x.altana.grantSession.mockImplementationOnce(async () => { throw new Error('relay timeout') })
    const out = await x.pass
    expect(x.steps).toEqual(['claim', 'relay submission'])
    expect(out.failed).toEqual([expect.objectContaining({ step: 'grant_ambiguous' })])
    expect(statusWrites().at(-1)).toMatch(/status = 'held'/)
    expect(x.altana.grantSession).toHaveBeenCalledTimes(1)
  })
})
