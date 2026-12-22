import { afterEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { WOULD_ACT, type CharterKind } from '@marque/charters'

// Offline: the database and chain reads are stubs. A Range Keeper charter whose preview says it would act, with a
// registered agent session and every path on, is acted on only when CHARTERS_ACT_ONLY lets it through.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57' // the E5 Range Keeper (chain 97)
const OTHER = '0xf21cd1f495df89dd37e77315e1a29a5d9cc122a8' // the expired E5 Grid Band
const dialect = new PgDialect()
const dbx = vi.hoisted(() => ({ queries: [] as string[], armed: [] as string[] }))
vi.mock('@marque/db', () => ({
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const text = dialect.sqlToQuery(q).sql.replace(/\s+/g, ' ').trim()
      dbx.queries.push(text)
      if (text.includes('from charter_v2 where')) return { rows: dbx.armed.map((address) => ({ address, executors: [], created_at: new Date(Date.now() - 86_400_000).toISOString(), created_tx: `0x${'a'.repeat(64)}` })) }
      if (text.startsWith('select session, status from charter_watch_key')) return { rows: [{ session: { stub: true }, status: 'registered' }] }
      if (text.startsWith('insert into charter_attempt')) return { rows: [{ id: '1' }] }
      return { rows: [] }
    },
  }),
}))
vi.mock('../signing-scope.js', async (original) => ({
  ...(await original<typeof import('../signing-scope.js')>()),
  checkTestnetCharter: vi.fn(async () => undefined), assertTestnetChain: vi.fn(async () => undefined),
}))
import { watchOnceV2 } from './watch'

const wouldAct = [...WOULD_ACT.range][0]!
// The watch reads each kind at most once per cadence (module state): each pass starts a day after the last.
let clock = Date.now()
function pass(addresses: string[]) {
  vi.useFakeTimers({ toFake: ['Date'] })
  clock += 86_400_000
  vi.setSystemTime(clock)
  dbx.queries = []
  dbx.armed = addresses
  const logs: string[] = []
  const altana = { execute: vi.fn(async () => ({ callsId: 'x' })) }
  const sendTransaction = vi.fn(async () => `0x${'c'.repeat(64)}`)
  const backup = { account: { address: `0x${'b'.repeat(40)}` }, chain: { id: 97 }, sendTransaction }
  const client = {
    getBlockNumber: vi.fn(async () => 1n),
    multicall: vi.fn(async ({ contracts }: { contracts: unknown[] }) => contracts.map(() => ({ status: 'success', result: [wouldAct, 0, 0, 0, 0] }))),
    simulateContract: vi.fn(async () => ({})), estimateGas: vi.fn(async () => 1n), getGasPrice: vi.fn(async () => 1n),
    getTransactionReceipt: vi.fn(async () => null),
  }
  const kinds = new Set<CharterKind>(['range'])
  const run = watchOnceV2({
    chainId: 97, client: client as never, master: `0x${'6'.repeat(64)}`, altana: altana as never, altanaKinds: kinds,
    direct: {}, backup: backup as never, privateSend: null, graceMs: 0, dryRun: false,
    enabled: { altana: true, direct: true, backup: true }, kinds, log: (e) => { logs.push(e) }, onSpend: () => undefined,
  })
  return { run, logs, altana, sendTransaction, attempts: () => dbx.queries.filter((q) => q.startsWith('insert into charter_attempt')).length }
}

describe('a watch pass acts only on Charters in CHARTERS_ACT_ONLY', () => {
  afterEach(() => { delete process.env['CHARTERS_ACT_ONLY']; vi.useRealTimers() })

  it('none: a would-act Range Keeper is read, never acted on (no attempt row, no relay call, no transaction)', async () => {
    process.env['CHARTERS_ACT_ONLY'] = 'none'
    const p = pass([RANGE])
    const out = await p.run
    expect(out.wouldAct).toBe(1)
    expect(p.logs).toContain('v2_not_allowlisted')
    expect(p.attempts()).toBe(0)
    expect(p.altana.execute).not.toHaveBeenCalled()
    expect(p.sendTransaction).not.toHaveBeenCalled()
  })

  it('a one-Charter list: only that Charter reaches the act path; another would-act Charter is refused', async () => {
    process.env['CHARTERS_ACT_ONLY'] = RANGE
    const p = pass([OTHER, RANGE])
    const out = await p.run
    expect(out.wouldAct).toBe(2)
    expect(p.logs.filter((e) => e === 'v2_not_allowlisted')).toHaveLength(1)
    expect(p.attempts()).toBe(1) // the Range Keeper only
    expect(dbx.queries.find((q) => q.startsWith('insert into charter_attempt'))).toBeDefined()
  })

  it('unset: the act path is reached as before (no change for processes that do not set it)', async () => {
    const p = pass([OTHER])
    await p.run
    expect(p.logs).not.toContain('v2_not_allowlisted')
    expect(p.attempts()).toBe(1)
  })
})
