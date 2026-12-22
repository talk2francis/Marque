import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { EXECUTORS } from '@marque/charters'

// Offline: a Grid Band armed after a Range-only pass read its queues must wait for the next pass, never be recorded as
// "no session" (that row would keep it out of the grant queue for good).
const GRID = '0xf21cd1f495df89dd37e77315e1a29a5d9cc122a8'
const dialect = new PgDialect()
const dbx = vi.hoisted(() => ({ queries: [] as string[] }))
vi.mock('@marque/db', () => ({
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const text = dialect.sqlToQuery(q).sql.replace(/\s+/g, ' ').trim()
      dbx.queries.push(text)
      if (text.startsWith('select c.address, c.kind')) return { rows: [{ address: GRID, kind: 3, executors: [EXECUTORS.lattice], created_tx: `0x${'a'.repeat(64)}`, expires_at: new Date(Date.now() + 86_400_000).toISOString() }] }
      return { rows: [] }
    },
  }),
}))
vi.mock('../signing-scope.js', async (original) => ({ ...(await original<typeof import('../signing-scope.js')>()), signingFloor: () => '0', checkTestnetCharter: vi.fn(async () => undefined) }))
import { keysOnceV2 } from './keys'

const run = (deferAgents?: Set<'keel' | 'lattice' | 'sluicegate'>) => keysOnceV2({
  client: {} as never, altana: { grantSession: vi.fn() } as never, chainId: 97, master: `0x${'6'.repeat(64)}`,
  admins: new Map([['bound', { agent: 'bound', key: `0x${'3'.repeat(64)}`, address: EXECUTORS.bound }]]), altanaKinds: new Set(['grid', 'range']),
  dryRun: false, lock: { assertHeld: async () => undefined, stopping: () => false }, log: () => undefined, ...(deferAgents ? { deferAgents } : {}),
})

describe('a v2 Charter whose agent key this pass did not unlock', () => {
  beforeEach(() => { dbx.queries = [] })
  it('waits for the next pass: not recorded, counted as deferred', async () => {
    const out = await run(new Set(['keel', 'lattice', 'sluicegate']))
    expect(out).toMatchObject({ granted: 0, skipped: 0, deferred: 1, failed: [] })
    expect(dbx.queries.some((q) => q.startsWith('insert into charter_watch_key'))).toBe(false)
  })
  it('without the deferral (an agent never loaded on purpose) it is recorded once, as before', async () => {
    const out = await run()
    expect(out).toMatchObject({ skipped: 1, deferred: 0 })
    expect(dbx.queries.filter((q) => q.startsWith('insert into charter_watch_key'))).toHaveLength(1)
  })
})
