import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

// Offline: database, relay and KeyStore are stubs. What is real is revokeOne's decision of what to unlock, what to
// revoke, what to write and when it counts as revoked.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57' // the E5 Range Keeper (chain 97)
const LOAN = '0x2e442016810f4af8264ec3840a308f8dd997d125'
const BOUND = '0x788a000000000000000000000000000000ac5d00'
const dialect = new PgDialect()
const m = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, writes: [] as Array<{ sql: string; params: unknown[] }>, rowMoved: false }))
vi.mock('@marque/db', () => ({
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q)
      const text = sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('select')) return { rows: m.row ? [m.row] : [] }
      m.writes.push({ sql: text, params })
      // A fenced write finds the row as it was read (or as this run's own mark left it), unless the test moved it on.
      if (m.rowMoved) return { rows: [] }
      if (text.includes(' as stamp')) return { rows: [{ stamp: '2026-12-23T10:00:00.000001Z' }] }
      if (text.includes('returning guard')) return { rows: [{ guard: RANGE }] }
      return { rows: [] }
    },
  }),
}))
vi.mock('@altananetwork/sdk', () => ({ signerFromPrivateKey: (key: string) => ({ key }) }))
vi.mock('./sessions.js', () => ({ networkOf: () => ({ keyStore: '0x0000000000000000000000000000000000000ks1' }) }))
import { derivedKey, revokeOne, type RevokeOneDeps } from './revoke-one'

const MASTER = `0x${'6'.repeat(64)}` as const
const DERIVED = derivedKey(MASTER, 'range', '0x7D1817bd605CFd4c51a943D2fe8E72c38600Ed57')

function deps(validity: boolean[], over: Partial<RevokeOneDeps> = {}) {
  const reads: unknown[] = []
  const client = {
    getChainId: vi.fn(async () => 97),
    readContract: vi.fn(async (q: { functionName: string; args: unknown[] }) => { reads.push(q); return validity.length > 1 ? validity.shift()! : validity[0]! }),
  }
  const altana = { createWallet: vi.fn(async () => ({ address: BOUND })), revokeSession: vi.fn(async (_opts: Record<string, unknown>) => ({ status: 'success', transactionHash: `0x${'e'.repeat(64)}`, callsId: 'c' })) }
  const loadAdmin = vi.fn(() => ({ key: `0x${'3'.repeat(64)}` as const, address: BOUND as `0x${string}` }))
  const d: RevokeOneDeps = {
    client: client as never, loadAdmin, altana: async () => altana as never, master: MASTER,
    executors: { keel: `0x${'a'.repeat(40)}`, lattice: `0x${'b'.repeat(40)}`, bound: BOUND, sluicegate: `0x${'c'.repeat(40)}` },
    log: () => undefined, sleep: async () => undefined, dryRun: false, lock: { assertHeld: async () => undefined, stopping: () => false }, ...over,
  }
  return { d, client, altana, loadAdmin, reads }
}
const rangeRow = (): Record<string, unknown> => ({ guard: '0x7D1817bd605CFd4c51a943D2fe8E72c38600Ed57', kind: 4, agent: 'bound', wallet_address: BOUND, key_id: DERIVED.keyId, session_public_key: DERIVED.publicKey, session: { publicKey: DERIVED.publicKey }, status: 'registered', version: 2, error: null, stamp: '2026-12-11T16:40:02.123456Z' })

describe('early revocation of exactly one Range session', () => {
  beforeEach(() => { m.row = rangeRow(); m.writes = []; m.rowMoved = false })

  it('revokes that key with Bound alone, verifies it on KeyStore, never calls the Charter, writes only its row', async () => {
    const x = deps([true, true, false]) // valid before; still valid on the first read after; then invalid
    const r = await revokeOne(RANGE, new Set([RANGE]), x.d)
    expect(r).toMatchObject({ outcome: 'revoked', keyId: DERIVED.keyId })
    expect(x.loadAdmin).toHaveBeenCalledTimes(1)
    expect(x.loadAdmin).toHaveBeenCalledWith('bound')
    expect(x.altana.revokeSession).toHaveBeenCalledTimes(1)
    // Revoked by the public key derived here, not by the stored session object.
    expect(x.altana.revokeSession.mock.calls[0]?.[0]).toMatchObject({ chainId: 97, wallet: { address: BOUND }, session: DERIVED.publicKey })
    // Every chain read is KeyStore's isValidKey for Bound and this key: nothing reads or writes the Charter itself.
    expect(x.reads.every((q) => (q as { functionName: string }).functionName === 'isValidKey')).toBe(true)
    expect(x.reads.every((q) => JSON.stringify((q as { args: unknown[] }).args) === JSON.stringify([BOUND, DERIVED.keyId]))).toBe(true)
    expect(m.writes.length).toBe(2)
    for (const w of m.writes) { expect(w.sql).toMatch(/^update charter_watch_key .* where chain_id = 97 and lower\(guard\) = \$\d+ and version = 2 and status = (\$\d+|'revoking') and to_char\(charter_watch_key\.updated_at .*\) = \$\d+ returning .*$/); expect(w.params).toContain(RANGE) }
    expect(m.writes[1]!.params).toContain('revoked')
  })

  it('already invalid on KeyStore: reported as already invalid (never as a revocation by this run), nothing unlocked or sent', async () => {
    const x = deps([false])
    const r = await revokeOne(RANGE, new Set([RANGE]), x.d)
    expect(r).toEqual({ outcome: 'already_invalid', keyId: DERIVED.keyId })
    expect(m.writes[0]!.sql).toMatch(/already showed the key invalid, nothing sent/)
    expect(x.loadAdmin).not.toHaveBeenCalled()
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(m.writes).toHaveLength(1)
  })

  it('sent but KeyStore still shows the key after a minute: still_valid, never reported as revoked', async () => {
    const x = deps([true])
    const r = await revokeOne(RANGE, new Set([RANGE]), x.d)
    expect(r.outcome).toBe('still_valid')
    expect(m.writes.at(-1)!.params).toContain('revoking')
    expect(x.reads.length).toBe(13) // one before, twelve after
  })

  it('a dry run reads and reports, and unlocks, sends and writes nothing', async () => {
    const x = deps([true], { dryRun: true })
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'would_revoke' })
    expect(x.loadAdmin).not.toHaveBeenCalled()
    expect(m.writes).toHaveLength(0)
  })

  it.each(<Array<[string, ReadonlySet<string> | null, string, () => void]>>[
    ['no allowlist', null, RANGE, () => undefined],
    ['allowlist none', new Set<string>(), RANGE, () => undefined],
    ['allowlist names another Charter', new Set([LOAN]), RANGE, () => undefined],
    ['allowlist names two Charters', new Set([RANGE, LOAN]), RANGE, () => undefined],
    ['not an address', new Set([RANGE]), '0x7d18', () => undefined],
    ['no row', new Set([RANGE]), RANGE, () => { m.row = null }],
    ['kind and agent disagree', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), kind: 1 } }],
    ['not v2', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), version: 1 } }],
    ['registered with no key id', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), key_id: null } }],
    ['a recorded key id that is not the derived one', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), key_id: `0x${'d'.repeat(64)}` } }],
    ['a recorded public key that is not the derived one', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), session_public_key: `0x04${'1'.repeat(128)}` } }],
    ['a stored session for another key', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), session: { publicKey: `0x04${'2'.repeat(128)}` } } }],
    ['a stored session with no readable key', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), session: { publicKey: 7 } } }],
    ['a row that recorded no session', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), status: 'none', key_id: null } }],
    ['a row already revoked', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), status: 'revoked' } }],
    ['owned by another wallet', new Set([RANGE]), RANGE, () => { m.row = { ...rangeRow(), wallet_address: `0x${'f'.repeat(40)}` } }],
  ])('refuses before unlocking anything: %s', async (_name, only, charter, setup) => {
    setup()
    const x = deps([true])
    expect(await revokeOne(charter, only, x.d)).toMatchObject({ outcome: 'refused' })
    expect(x.loadAdmin).not.toHaveBeenCalled()
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(m.writes).toHaveLength(0)
  })

  it.each(['held', 'failed', 'granting'])('ambiguous grant (%s, no session stored): KeyStore shows the derived key, so it is revoked by that key', async (status) => {
    m.row = { ...rangeRow(), status, key_id: null, session_public_key: null, session: null }
    const x = deps([true, false])
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'revoked', keyId: DERIVED.keyId })
    expect(x.altana.revokeSession.mock.calls[0]?.[0]).toMatchObject({ session: DERIVED.publicKey })
    expect(x.reads.every((q) => JSON.stringify((q as { args: unknown[] }).args) === JSON.stringify([BOUND, DERIVED.keyId]))).toBe(true)
  })

  it.each(['held', 'failed', 'granting'])('ambiguous grant (%s) KeyStore shows invalid: not proof, nothing sent, the row keeps its status', async (status) => {
    m.row = { ...rangeRow(), status, key_id: null, session_public_key: null, session: null }
    const x = deps([false])
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'held_unresolved', keyId: DERIVED.keyId })
    expect(x.loadAdmin).not.toHaveBeenCalled()
    expect(m.writes.map((w) => w.sql)).toEqual([`update charter_watch_key set last_checked_at = now() where chain_id = 97 and lower(guard) = $1 and version = 2 and status = $2 and to_char(charter_watch_key.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') = $3`])
  })

  it('a registered key KeyStore shows invalid is still reported as already invalid (not ambiguous)', async () => {
    const x = deps([false])
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'already_invalid' })
  })

  it('a dry run needs no master: it checks the recorded key id against the recorded public key, and writes nothing', async () => {
    const x = deps([true], { dryRun: true, master: undefined })
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'would_revoke', keyId: DERIVED.keyId })
    expect(x.loadAdmin).not.toHaveBeenCalled()
    expect(m.writes).toHaveLength(0)
    m.row = { ...rangeRow(), session_public_key: `0x04${'1'.repeat(128)}` }
    expect(await revokeOne(RANGE, new Set([RANGE]), deps([true], { dryRun: true, master: undefined }).d)).toMatchObject({ outcome: 'refused', reason: 'the recorded key id is not the hash of the recorded public key' })
    m.row = { ...rangeRow(), key_id: null, status: 'held' }
    expect(await revokeOne(RANGE, new Set([RANGE]), deps([true], { dryRun: true, master: undefined }).d)).toMatchObject({ outcome: 'refused' })
  })

  it('a real run without the master is refused before anything is unlocked', async () => {
    const x = deps([true], { master: undefined })
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'refused', reason: 'a real run needs the master to derive the key' })
    expect(x.loadAdmin).not.toHaveBeenCalled()
  })

  it('refuses a chain that is not 97 before reading anything', async () => {
    const x = deps([true])
    x.client.getChainId.mockResolvedValue(56)
    await expect(revokeOne(RANGE, new Set([RANGE]), x.d)).rejects.toThrow(/chain 97/)
    expect(x.reads).toHaveLength(0)
  })
})

describe('early revocation runs only under the operator lock, and never overwrites a newer state', () => {
  beforeEach(() => { m.row = rangeRow(); m.writes = []; m.rowMoved = false })

  it('a real run without the operator lock is refused before anything is read, unlocked or sent', async () => {
    const x = deps([true], { lock: undefined })
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'refused', reason: 'a real run must hold the operator lock' })
    expect(x.loadAdmin).not.toHaveBeenCalled()
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(m.writes).toHaveLength(0)
  })

  it('a stop arriving during the lock check before the revocation: nothing is sent, the row says so', async () => {
    let stopping = false
    const steps: string[] = []
    const lock = { assertHeld: vi.fn(async (step: string) => { steps.push(step); if (step === 'revocation') { await Promise.resolve(); stopping = true } }), stopping: () => stopping }
    const x = deps([true], { lock })
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'stopped', keyId: DERIVED.keyId })
    expect(steps).toEqual(['wallet creation', 'marking the revocation', 'revocation'])
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(m.writes.at(-1)!.params).toEqual(expect.arrayContaining([expect.stringMatching(/stop requested before the revocation was sent: nothing sent/)]))
    expect(m.writes.at(-1)!.sql).toMatch(/status = 'revoking' and to_char\(charter_watch_key\.updated_at/) // fenced to this run's own mark
  })

  it('a stop arriving during the lock check before the wallet registration: no relay request at all, the row untouched', async () => {
    let stopping = false
    const steps: string[] = []
    const lock = { assertHeld: vi.fn(async (step: string) => { steps.push(step); if (step === 'wallet creation') { await Promise.resolve(); stopping = true } }), stopping: () => stopping }
    const x = deps([true], { lock })
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toEqual({ outcome: 'stopped', keyId: DERIVED.keyId })
    expect(steps).toEqual(['wallet creation'])
    expect(x.altana.createWallet).not.toHaveBeenCalled()
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(m.writes).toHaveLength(0)
  })

  it('the lock lost at the check before the wallet registration: no relay request, the row untouched', async () => {
    const lock = { assertHeld: vi.fn(async (step: string) => { if (step === 'wallet creation') throw new Error(`the operator lock is no longer held (before ${step})`) }), stopping: () => false }
    const x = deps([true], { lock })
    await expect(revokeOne(RANGE, new Set([RANGE]), x.d)).rejects.toThrow(/no longer held \(before wallet creation\)/)
    expect(x.altana.createWallet).not.toHaveBeenCalled()
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
    expect(m.writes).toHaveLength(0)
  })

  it('the row changed after it was read (another procedure moved it on): nothing is sent', async () => {
    m.rowMoved = true
    const x = deps([true])
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'refused', reason: 'the row changed after it was read: nothing sent' })
    expect(x.altana.revokeSession).not.toHaveBeenCalled()
  })

  it('a failed row KeyStore shows valid is revoked with its own failed record kept in the row\'s text', async () => {
    m.row = { ...rangeRow(), status: 'failed', error: 'relay code 300 (the 11 Dec attempt)', session: null, session_public_key: null }
    const x = deps([true, false])
    expect(await revokeOne(RANGE, new Set([RANGE]), x.d)).toMatchObject({ outcome: 'revoked' })
    for (const w of m.writes) expect(w.params).toEqual(expect.arrayContaining([expect.stringMatching(/\(the row was failed: relay code 300 \(the 11 Dec attempt\)\)/)]))
  })
})
