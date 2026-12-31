import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { WOULD_ACT, type CharterKind } from '@marque/charters'
import { actOnceChainRefusal, actOnceKindRefusal, assertActOnceScope, parseActOnce } from '../act-once'

// Offline: the database is an in-memory charter_attempt table that survives a module reload (a process restart), and
// the chain is a stub whose Charter action count the test sets. The SQL guard itself is tested against PostgreSQL in
// act-once.integration.test.ts; here the stub applies the same rule (no attempt since <since>) to the insert.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57' // the E5 Range Keeper (chain 97)
const OTHER = '0xf21cd1f495df89dd37e77315e1a29a5d9cc122a8'
const SINCE = '2026-12-20T10:00:00Z'
const dialect = new PgDialect()
type Attempt = { id: string; address: string; status: string; prepared_at: number; path: string }
const db = vi.hoisted(() => ({ attempts: [] as Attempt[], armed: [] as string[], n: 0 }))
const fakeDb = vi.hoisted(() => ({ obj: null as unknown }))
vi.mock('@marque/db', () => ({
  chartersDb: () => fakeDb.obj,
}))
fakeDb.obj = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeDb.obj),
    execute: async (q: SQL) => {
      const { sql: raw, params } = dialect.sqlToQuery(q)
      const text = raw.replace(/\s+/g, ' ').trim()
      if (text.includes('from charter_v2 where')) return { rows: db.armed.map((address) => ({ address, executors: [], created_at: new Date(Date.now() - 86_400_000).toISOString(), created_tx: `0x${'a'.repeat(64)}` })) }
      if (text.startsWith('select session, status from charter_watch_key')) return { rows: [{ session: { stub: true }, status: 'registered' }] }
      if (text.startsWith('select id, path, status, sent_at from charter_attempt')) {
        const a = db.attempts.find((x) => x.address === params[1] && ['prepared', 'sent', 'pending'].includes(x.status))
        return { rows: a ? [{ id: a.id, path: a.path, status: a.status, sent_at: new Date().toISOString() }] : [] }
      }
      if (text.startsWith('insert into charter_attempt')) {
        const address = params[1] as string
        if (db.attempts.some((x) => x.address === address && ['prepared', 'sent', 'pending'].includes(x.status))) throw new Error('unique violation charter_attempt_open_uq')
        if (text.includes('not exists')) {
          const since = Date.parse(params.find((p) => typeof p === 'string' && /^\d{4}-\d\d-\d\dT/.test(p)) as string)
          if (db.attempts.some((x) => x.address === address && x.prepared_at >= since)) return { rows: [] }
        }
        const id = String(++db.n)
        db.attempts.push({ id, address, status: 'prepared', prepared_at: Date.now(), path: params[2] as string })
        return { rows: [{ id }] }
      }
      if (text.startsWith('update charter_attempt set status =')) {
        const id = params.at(-1) as string
        const a = db.attempts.find((x) => x.id === id)
        if (a) a.status = /'pending'/.test(text) ? 'pending' : /'sent'/.test(text) ? 'sent' : String(params[0])
      }
      return { rows: [] }
    },
}
vi.mock('./keys.js', async (original) => ({ ...(await original<typeof import('./keys.js')>()), sessionForV2: () => ({ stub: true }) }))
vi.mock('../signing-scope.js', async (original) => ({
  ...(await original<typeof import('../signing-scope.js')>()),
  checkTestnetCharter: vi.fn(async () => undefined), assertTestnetChain: vi.fn(async () => undefined),
}))

let clock = Date.parse(SINCE) + 60_000
let chainActions = 0n
let sendFails = false
async function pass(addresses: string[], opts: { restart?: boolean; kind?: CharterKind } = {}) {
  if (opts.restart) vi.resetModules() // module state (cadence, degraded, samples) is lost; the table and chain are not
  const { watchOnceV2 } = await import('./watch')
  vi.useFakeTimers({ toFake: ['Date'] })
  clock += 86_400_000
  vi.setSystemTime(clock)
  db.armed = addresses
  const logs: string[] = []
  const altana = { execute: vi.fn(async () => { if (sendFails) throw new Error('relay refused'); return { callsId: 'x' } }) }
  const sendTransaction = vi.fn(async () => `0x${'c'.repeat(64)}`)
  const client = {
    getBlockNumber: vi.fn(async () => 1n),
    multicall: vi.fn(async ({ contracts }: { contracts: unknown[] }) => contracts.map(() => ({ status: 'success', result: [[...WOULD_ACT[opts.kind ?? 'range']][0]!, 0, 0, 0, 0] }))),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => { if (functionName !== 'actions') throw new Error(functionName); return chainActions }),
    simulateContract: vi.fn(async () => ({})), estimateGas: vi.fn(async () => 1n), getGasPrice: vi.fn(async () => 1n),
    getTransactionReceipt: vi.fn(async () => null),
  }
  const kinds = new Set<CharterKind>([opts.kind ?? 'range'])
  await watchOnceV2({
    chainId: 97, client: client as never, master: `0x${'6'.repeat(64)}`, altana: altana as never, altanaKinds: kinds,
    direct: {}, backup: { account: { address: `0x${'b'.repeat(40)}` }, chain: { id: 97 }, sendTransaction } as never, privateSend: null, graceMs: 0, dryRun: false,
    enabled: { altana: true, direct: true, backup: true }, kinds, log: (e) => { logs.push(e) }, onSpend: () => undefined,
  })
  return { logs, sends: altana.execute.mock.calls.length + sendTransaction.mock.calls.length }
}
const close = (status: string) => { for (const a of db.attempts) if (['prepared', 'sent', 'pending'].includes(a.status)) a.status = status }

describe('CHARTERS_ACT_ONCE: one action, persistently', () => {
  beforeEach(() => { db.attempts = []; db.n = 0; chainActions = 0n; sendFails = false; process.env['CHARTERS_ACT_ONLY'] = RANGE; process.env['CHARTERS_ACT_ONCE'] = `${RANGE}@0@${SINCE}` })
  afterEach(() => { delete process.env['CHARTERS_ACT_ONLY']; delete process.env['CHARTERS_ACT_ONCE']; vi.useRealTimers() })

  it('duplicate: the first pass sends once; later passes never send again, whatever happened to the first attempt', async () => {
    expect((await pass([RANGE])).sends).toBe(1)
    // still open (no receipt yet): the open attempt holds the Charter
    expect((await pass([RANGE])).sends).toBe(0)
    for (const status of ['failed', 'superseded', 'confirmed']) {
      close(status)
      const p = await pass([RANGE])
      expect(p.sends).toBe(0)
      expect(p.logs).toContain('v2_act_once_spent')
    }
    expect(db.attempts).toHaveLength(1)
  })

  it('delayed receipt: the send was closed as dropped, then landed late; the chain count stops it even without the row', async () => {
    expect((await pass([RANGE])).sends).toBe(1)
    close('failed') // reconcile thought it dropped
    chainActions = 1n // it landed after all
    db.attempts = [] // and even if the database row were lost
    const p = await pass([RANGE])
    expect(p.sends).toBe(0)
    expect(p.logs).toContain('v2_act_once_refused')
  })

  it('process restart: a fresh module (no memory of the send) still refuses', async () => {
    expect((await pass([RANGE])).sends).toBe(1)
    close('failed')
    const p = await pass([RANGE], { restart: true })
    expect(p.sends).toBe(0)
    expect(p.logs).toContain('v2_act_once_spent')
  })

  it('never acts when the chain already shows more actions than the budget allows, and never on another Charter', async () => {
    chainActions = 1n
    expect((await pass([RANGE])).sends).toBe(0)
    chainActions = 0n
    process.env['CHARTERS_ACT_ONLY'] = `${RANGE},${OTHER}`
    const p = await pass([OTHER])
    expect(p.sends).toBe(0)
    expect(p.logs).toContain('v2_act_once_refused')
  })

  for (const kind of ['loan', 'grid'] as const) {
    it(`${kind}: the same one-action budget holds for a ${kind === 'loan' ? 'Loan Guard' : 'Grid Band'} run`, async () => {
      expect((await pass([RANGE], { kind })).sends).toBe(1)
      close('failed')
      expect((await pass([RANGE], { kind })).sends).toBe(0)
      expect((await pass([RANGE], { kind, restart: true })).sends).toBe(0)
      db.attempts = []; chainActions = 1n
      expect((await pass([RANGE], { kind })).sends).toBe(0)
      expect(db.attempts).toHaveLength(0)
    })
  }

  it('without CHARTERS_ACT_ONCE a closed attempt is followed by a new one, as before', async () => {
    delete process.env['CHARTERS_ACT_ONCE']
    expect((await pass([RANGE])).sends).toBe(1)
    close('failed')
    expect((await pass([RANGE])).sends).toBe(1)
  })

  it('failed send: the relay refused, the attempt closed as failed, and no later pass tries again', async () => {
    sendFails = true
    const first = await pass([RANGE])
    expect(first.logs).toContain('v2_act_send_failed')
    expect(db.attempts.map((a) => a.status)).toEqual(['failed'])
    sendFails = false
    expect((await pass([RANGE])).sends).toBe(0)
    expect((await pass([RANGE], { restart: true })).sends).toBe(0)
  })

  it('scope: chain 97, exactly one kind of loan, grid or range (never yield), CHARTERS_ACT_ONLY exactly that Charter', () => {
    const once = parseActOnce(`${RANGE}@0@${SINCE}`)
    for (const k of ['range', 'loan', 'grid']) expect(assertActOnceScope(once, new Set([RANGE]), { chains: [97], v2Kinds: new Set([k]) })).toBe(k)
    expect(assertActOnceScope(null, null, { chains: [56], v2Kinds: new Set(['yield']) })).toBeNull()
    expect(() => assertActOnceScope(once, new Set([RANGE]), { chains: [56, 97], v2Kinds: new Set(['range']) })).toThrow(/chain 97/)
    expect(() => assertActOnceScope(once, new Set([RANGE]), { chains: [97], v2Kinds: new Set(['range', 'grid']) })).toThrow(/exactly one of loan, grid or range/)
    expect(() => assertActOnceScope(once, new Set([RANGE]), { chains: [97], v2Kinds: new Set(['yield']) })).toThrow(/exactly one of loan, grid or range/)
    expect(() => assertActOnceScope(once, new Set([RANGE]), { chains: [97], v2Kinds: new Set() })).toThrow(/exactly one of loan, grid or range/)
    expect(() => assertActOnceScope(once, new Set([RANGE, OTHER]), { chains: [97], v2Kinds: new Set(['range']) })).toThrow(/exactly the same Charter/)
  })

  it('reads the Charter: the configured kind on chain 97 only, before the worker starts and before every attempt', async () => {
    const once = parseActOnce(`${RANGE}@0@${SINCE}`)!
    const consts: Record<string, number> = { KIND_LOAN_GUARD: 1, KIND_YIELD_SWEEP: 2, KIND_GRID_BAND: 3, KIND_RANGE_KEEPER: 4 }
    const chain = (id: number, kind: number) => ({ getChainId: async () => id, readContract: async ({ functionName }: { functionName: string }) => (functionName === 'kind' ? kind : consts[functionName] ?? 0n) })
    expect(await actOnceKindRefusal(chain(97, 4) as never, once, 'range')).toBeNull()
    expect(await actOnceKindRefusal(chain(97, 1) as never, once, 'loan')).toBeNull()
    expect(await actOnceKindRefusal(chain(97, 3) as never, once, 'grid')).toBeNull()
    expect(await actOnceKindRefusal(chain(97, 3) as never, once, 'range')).toMatch(/not a Range Keeper/)
    expect(await actOnceKindRefusal(chain(97, 2) as never, once, 'loan')).toMatch(/not a Loan Guard/)
    expect(await actOnceKindRefusal(chain(97, 4) as never, once, 'grid')).toMatch(/not a Grid Band/)
    expect(await actOnceKindRefusal(chain(97, 2) as never, once, 'yield' as never)).toMatch(/not loan, grid or range/)
    expect(await actOnceKindRefusal(chain(56, 4) as never, once, 'range')).toMatch(/chain 97/)
    expect(await actOnceChainRefusal(chain(97, 4) as never, once, RANGE, 56, 'range', 'range')).toMatch(/chain 97/)
    expect(await actOnceChainRefusal(chain(97, 4) as never, once, RANGE, 97, 'grid', 'range')).toMatch(/Range Keeper/)
    expect(await actOnceChainRefusal(chain(97, 4) as never, once, RANGE, 97, 'loan', 'grid')).toMatch(/Grid Band/)
    expect(await actOnceChainRefusal(chain(97, 4) as never, once, RANGE, 97, 'yield', 'yield')).toMatch(/exactly one of loan, grid or range/)
    expect(await actOnceChainRefusal(chain(97, 4) as never, once, RANGE, 97, 'range', undefined)).toMatch(/exactly one of loan, grid or range/)
  })

  it('refuses a budget that starts in the future', () => {
    expect(() => parseActOnce(`${RANGE}@0@2099-01-01T00:00:00Z`)).toThrow(/future/)
    expect(() => parseActOnce(`${RANGE}@0@2026-12-23T10:00:00Z`, Date.parse('2026-12-22T12:00:00Z'))).toThrow(/future/)
    expect(parseActOnce(`${RANGE}@0@2026-12-22T10:00:00Z`, Date.parse('2026-12-22T12:00:00Z'))).not.toBeNull()
  })

  it('parses only the exact form', () => {
    expect(parseActOnce(`${RANGE}@0@${SINCE}`)).toEqual({ charter: RANGE, baseline: 0n, since: SINCE })
    for (const bad of ['', RANGE, `${RANGE}@0`, `${RANGE}@-1@${SINCE}`, `${RANGE}@0@2026-12-23`, `0x7d18@0@${SINCE}`]) expect(() => parseActOnce(bad)).toThrow()
  })
})
