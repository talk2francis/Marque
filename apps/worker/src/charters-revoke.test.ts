import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Offline: the lock, the revocation and the chain are stubs. What is tested is that the standalone revocation
// (charters-revoke) cannot bypass the operator lock: it takes it before it reads the row, does nothing while another
// procedure holds it, holds an interrupted grant only within its own one-Charter scope, and releases the lock.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const m = vi.hoisted(() => ({ order: [] as string[], busy: false, lost: false, scope: null as unknown, revokeDeps: null as Record<string, unknown> | null }))
vi.mock('./charters/operator-lock.js', () => ({
  acquireOperatorLock: vi.fn(async (procedure: string) => {
    m.order.push(`lock:${procedure}`)
    if (m.busy) return null
    return { procedure, assertHeld: async () => undefined, lost: () => m.lost, stopping: () => false, requestStop: () => undefined, release: vi.fn(async () => { m.order.push('release') }) }
  }),
  holdInterrupted: vi.fn(async (_lock: unknown, chains: number[], scope: ReadonlySet<string>) => { m.order.push(`hold:${chains.join()}`); m.scope = [...scope]; return { held: [], outsideScope: 0 } }),
  stopOnSignals: () => () => undefined,
}))
vi.mock('./charters/revoke-one.js', () => ({
  revokeOne: vi.fn(async (_c: string, _only: unknown, d: Record<string, unknown>) => { m.order.push('revoke-one'); m.revokeDeps = d; return { outcome: 'held_unresolved', keyId: `0x${'1'.repeat(64)}` } }),
}))
vi.mock('./charters/signing-scope.js', () => ({
  assertTestnetEndpoints: vi.fn(async () => undefined), signingFloor: () => '1', signingExecutors: () => ({ keel: `0x${'a'.repeat(40)}`, bound: `0x${'b'.repeat(40)}` }),
  testnetReceiptTransport: () => (() => ({ request: async () => null })),
  keyDirFor: (_floor: string, agent: string) => ({ keel: 'keel-watcher', bound: 'bound-executor-2' } as Record<string, string>)[agent],
}))
vi.mock('./charters/relay-guard.js', () => ({ installRelayGuard: vi.fn(() => { m.order.push('relay-guard') }) }))
vi.mock('./charters/sessions.js', () => ({ altanaFor: vi.fn(), networkOf: () => ({ publicRpcUrl: 'https://bsc-testnet-rpc.publicnode.com' }) }))
vi.mock('@marque/db', () => ({ closeDb: vi.fn(async () => { m.order.push('close-db') }) }))
vi.mock('@marque/commerce', () => ({ loadKeystore: vi.fn() }))

async function start(argv: string[]) {
  vi.resetModules()
  const before = process.argv
  process.argv = [...before.slice(0, 2), '--charter', RANGE, ...argv]
  const lines: Array<Record<string, unknown>> = []
  const out = vi.spyOn(console, 'log').mockImplementation((s: string) => { lines.push(JSON.parse(s)) })
  const err = vi.spyOn(console, 'error').mockImplementation((e: unknown) => { lines.push({ event: 'error', message: String(e) }) })
  await import('./charters-revoke')
  await vi.waitFor(() => { if (!lines.some((l) => l['event'] === 'revoke_one_outcome' || l['event'] === 'error')) throw new Error('running') }, { timeout: 5000 })
  out.mockRestore(); err.mockRestore(); process.argv = before
  return lines
}

describe('charters-revoke runs only under the operator lock', () => {
  beforeEach(() => {
    Object.assign(m, { order: [], busy: false, lost: false, scope: null, revokeDeps: null })
    Object.assign(process.env, { CHARTERS_ACT_ONLY: RANGE, CHARTERS_DATABASE_URL: 'postgres://fixture', CHARTERS_SESSION_MASTER: `0x${'6'.repeat(64)}`, CHARTERS_DIR: '/nonexistent' })
    process.exitCode = undefined
  })
  afterEach(() => { for (const k of ['CHARTERS_ACT_ONLY', 'CHARTERS_DATABASE_URL', 'CHARTERS_SESSION_MASTER', 'CHARTERS_DIR']) delete process.env[k]; process.exitCode = undefined })

  it('takes the lock before it reads the row, holds interrupted grants only for its own Charter, passes the lock on, releases it', async () => {
    await start([])
    expect(m.order).toEqual(['relay-guard', 'lock:charters-revoke', 'hold:97', 'revoke-one', 'release', 'close-db'])
    expect(m.scope).toEqual([RANGE])
    expect(m.revokeDeps).toHaveProperty('lock')
  })

  it('another procedure holds the lock: nothing is read or sent, exit 4', async () => {
    m.busy = true
    const lines = await start([])
    expect(m.order).toEqual(['relay-guard', 'lock:charters-revoke', 'close-db'])
    expect(lines.find((l) => l['event'] === 'revoke_one_outcome')).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(/holds the operator lock/) })
    expect(process.exitCode).toBe(4)
  })

  it('a lost lock during the run is never reported as success', async () => {
    m.lost = true
    const lines = await start([])
    expect(lines.find((l) => l['event'] === 'revoke_one_outcome')).toMatchObject({ operatorLock: 'lost during the run' })
    expect(process.exitCode).toBe(2)
  })

  it('a dry run (secret-free, sends nothing) takes no lock', async () => {
    delete process.env['CHARTERS_SESSION_MASTER']
    await start(['--dry-run'])
    expect(m.order).toEqual(['revoke-one', 'close-db'])
    expect(m.revokeDeps).not.toHaveProperty('lock')
  })
})
