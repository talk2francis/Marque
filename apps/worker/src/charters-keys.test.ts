import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'

// Offline: the keystores, relay client, queues and passes are stubs. What is real is charters-keys' own decision of
// which admin keys to unlock and register, and its outcome line and exit status.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57' // the E5 Range Keeper (chain 97)
const KEYS = { 'keel-watcher': `0x${'1'.repeat(64)}`, 'lattice-executor': `0x${'2'.repeat(64)}`, 'bound-executor': `0x${'3'.repeat(64)}`, 'sluicegate-executor': `0x${'4'.repeat(64)}` } as const
const addr = (dir: keyof typeof KEYS) => privateKeyToAccount(KEYS[dir]).address
const m = vi.hoisted(() => ({
  pending: [] as unknown[], v2Result: {} as Record<string, unknown>, loaded: [] as string[], wallets: [] as string[],
  altanaKeelKey: [] as Array<string | undefined>, sessionsOnce: 0, keysOnceV2: [] as Array<Record<string, unknown>>,
}))
vi.mock('@marque/db', () => ({ closeDb: vi.fn(async () => undefined) }))
vi.mock('@marque/commerce', () => ({ loadKeystore: (path: string) => { const dir = path.split('/').pop() as keyof typeof KEYS; m.loaded.push(dir); return KEYS[dir] } }))
vi.mock('@altananetwork/sdk', () => ({ signerFromPrivateKey: (key: string) => ({ key }) }))
vi.mock('./charters/signing-scope.js', () => ({
  signingFloor: () => '1', signingExecutors: () => ({ keel: addr('keel-watcher'), lattice: addr('lattice-executor'), bound: addr('bound-executor'), sluicegate: addr('sluicegate-executor') }),
  assertTestnetEndpoints: vi.fn(async () => undefined), testnetReceiptTransport: () => (() => ({})) as never,
}))
vi.mock('./charters/sessions.js', () => ({
  networkOf: () => ({ publicRpcUrl: 'https://example.invalid' }),
  altanaFor: vi.fn(async (_c: unknown, keel: { key?: string }) => {
    m.altanaKeelKey.push(keel.key)
    return { createWallet: vi.fn(async ({ signer }: { signer: { key: `0x${string}` } }) => { const a = privateKeyToAccount(signer.key).address; m.wallets.push(a); return { address: a } }) }
  }),
  sessionsOnce: vi.fn(async () => { m.sessionsOnce += 1; return { granted: 0, revoked: 0, failed: [], grantedCharters: [] } }),
  sessionGrantQueue: vi.fn(), sessionRevokeQueue: vi.fn(),
}))
vi.mock('./charters/v2/keys.js', () => ({ v2GrantQueue: vi.fn(), v2RevokeQueue: vi.fn(), keysOnceV2: vi.fn(async (x: Record<string, unknown>) => { m.keysOnceV2.push(x); return m.v2Result }) }))
vi.mock('./charters/pending.js', async (original) => ({ ...(await original<typeof import('./charters/pending.js')>()), pendingKeyWork: vi.fn(async () => m.pending) }))

const work = (agents: string[], v1 = 0) => [{ chainId: 97, v1Grants: v1, v1Revokes: 0, v2Grants: agents.length, v2Revokes: 0, agents }]
const granted = (charters: string[]) => ({ granted: charters.length, revoked: 0, skipped: 0, deferred: 0, failed: [], grantedCharters: charters })

async function pass(env: Record<string, string> = {}, argv: string[] = []) {
  vi.resetModules()
  delete process.env['CHARTERS_KEYS_EXPECT']
  Object.assign(process.env, { CHARTERS_CHAINS: '97', CHARTERS_ACT_ONLY: RANGE, CHARTERS_SESSION_MASTER: `0x${'6'.repeat(64)}`, CHARTERS_DIR: '/nonexistent', CHARTERS_DATABASE_URL: 'postgres://fixture', ...env })
  const argvBefore = process.argv
  process.argv = [...argvBefore.slice(0, 2), ...argv]
  const lines: Array<Record<string, unknown>> = []
  const spy = vi.spyOn(console, 'log').mockImplementation((s: string) => { lines.push(JSON.parse(s)) })
  const exit = vi.spyOn(process, 'exit').mockImplementation(((c?: number) => { lines.push({ event: 'process_exit', code: c }); return undefined as never }) as never)
  await import('./charters-keys')
  await vi.waitFor(() => { if (!lines.some((l) => l['event'] === 'keys_outcome' || l['event'] === 'process_exit')) throw new Error('pass still running') }, { timeout: 5000 })
  spy.mockRestore(); exit.mockRestore(); process.argv = argvBefore
  const outcome = lines.find((l) => l['event'] === 'keys_outcome')
  return { lines, outcome, exitCode: process.exitCode }
}

describe('charters-keys unlocks only the admin keys its queued work needs', () => {
  beforeEach(() => { Object.assign(m, { pending: [], v2Result: granted([]), loaded: [], wallets: [], altanaKeelKey: [], sessionsOnce: 0, keysOnceV2: [] }); process.exitCode = undefined })
  afterEach(() => { for (const k of ['CHARTERS_ACT_ONLY', 'CHARTERS_KEYS_EXPECT', 'CHARTERS_SESSION_MASTER', 'CHARTERS_CHAINS', 'CHARTERS_DIR', 'CHARTERS_DATABASE_URL']) delete process.env[k]; process.exitCode = undefined })

  it('a Range-only pass loads and registers Bound alone: no Keel, Lattice or Sluicegate keystore, no v1 pass', async () => {
    m.pending = work(['bound'])
    m.v2Result = granted([RANGE])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' })
    expect(m.loaded).toEqual(['bound-executor'])
    expect(m.altanaKeelKey).toEqual([undefined]) // session-only client: the watcher wallet is never created
    expect(m.wallets).toEqual([addr('bound-executor')])
    expect(m.sessionsOnce).toBe(0)
    const admins = m.keysOnceV2[0]!['admins'] as Map<string, unknown>
    expect([...admins.keys()]).toEqual(['bound'])
    expect([...(m.keysOnceV2[0]!['deferAgents'] as Set<string>)].sort()).toEqual(['keel', 'lattice', 'sluicegate'])
    expect(r.lines.find((l) => l['event'] === 'keys_loaded')).toMatchObject({ agents: ['bound'] })
    expect(r.outcome).toMatchObject({ ok: true, idle: false, granted: 1, grantedCharters: [RANGE], exit: 0 })
    expect(r.exitCode).toBeUndefined()
  })

  it('an idle pass unlocks nothing, still writes one outcome line, and with expect=grant exits 3', async () => {
    m.pending = work([])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' })
    expect(m.loaded).toEqual([])
    expect(m.altanaKeelKey).toEqual([])
    expect(r.outcome).toMatchObject({ ok: true, idle: true, granted: 0, exit: 3, reason: 'idle: nothing was granted' })
    expect(r.exitCode).toBe(3)
  })

  it('a pass that worked but granted nothing exits 3 with expect=grant, 0 without', async () => {
    m.pending = work(['bound'])
    expect((await pass({ CHARTERS_KEYS_EXPECT: 'grant' })).exitCode).toBe(3)
    process.exitCode = undefined
    expect((await pass()).exitCode).toBeUndefined()
  })

  it('a dry run never reads as a grant', async () => {
    m.pending = work(['bound'])
    m.v2Result = granted([RANGE])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' }, ['--dry-run'])
    expect(r.outcome).toMatchObject({ dryRun: true, exit: 3 })
    expect(r.exitCode).toBe(3)
  })

  it('v1 work is the only reason the watcher key is unlocked', async () => {
    m.pending = work([], 1).map((p) => ({ ...p, agents: ['keel'] }))
    await pass()
    expect(m.loaded).toEqual(['keel-watcher'])
    expect(m.altanaKeelKey).toEqual([KEYS['keel-watcher']])
    expect(m.sessionsOnce).toBe(1)
    expect(m.wallets).toEqual([]) // Keel's wallet is created by its own client, not again per agent
  })

  it('refuses an unknown CHARTERS_KEYS_EXPECT before reading any queue', async () => {
    m.pending = work(['bound'])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grants' })
    expect(r.lines.some((l) => l['event'] === 'process_exit' && l['code'] === 1)).toBe(true)
    expect(m.loaded).toEqual([])
  })
})
