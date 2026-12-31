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
  previews: 0, wants: true, chainChecks: 0, fileReads: [] as string[], fileWrites: [] as string[],
  order: [] as string[], lockBusy: false, lockStopping: false, lockLost: false, lockTaken: 0, lockReleased: 0, stopAt: '' as string,
  altanaLock: [] as boolean[], guards: [] as string[][], relayCheckResult: {} as Record<string, unknown>, ready: ['bound'] as string[],
}))
// The operator lock is a stub here (operator-lock.integration.test.ts runs it in PostgreSQL); what is tested is where
// charters-keys takes it, what it does when it is busy, stopping or lost, and that every relay step checks it.
vi.mock('./charters/operator-lock.js', async (original) => ({
  maySend: (await original<typeof import('./charters/operator-lock.js')>()).maySend, // the real check: lock, then the stop flag
  acquireOperatorLock: vi.fn(async () => {
    m.order.push('lock')
    if (m.lockBusy) return null
    m.lockTaken += 1
    return {
      procedure: 'charters-keys',
      // stopAt: SIGTERM arrives while this check is in flight (the check itself still finds the lock held).
      assertHeld: vi.fn(async (step: string) => { m.order.push(`assert:${step}`); if (step === m.stopAt) { await Promise.resolve(); m.lockStopping = true } if (m.lockLost) throw new Error(`the operator lock is no longer held (before ${step})`) }),
      lost: () => m.lockLost, stopping: () => m.lockStopping, requestStop: () => { m.lockStopping = true },
      release: vi.fn(async () => { m.lockReleased += 1; m.order.push('release') }),
    }
  }),
  holdInterrupted: vi.fn(async () => { m.order.push('hold-interrupted'); return { held: [], outsideScope: 0 } }),
  stopOnSignals: () => () => undefined,
}))
// Every read of charters.env (which also holds the master) and every file write is recorded.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync: ((path: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) => { m.fileReads.push(String(path).split('/').pop()!); return (fs.readFileSync as (...a: unknown[]) => unknown)(path, ...rest) }) as typeof fs.readFileSync,
    writeFileSync: ((path: Parameters<typeof fs.writeFileSync>[0]) => { m.fileWrites.push(String(path).split('/').pop()!) }) as typeof fs.writeFileSync,
  }
})
vi.mock('@marque/db', () => ({ closeDb: vi.fn(async () => undefined) }))
vi.mock('@marque/commerce', () => ({ loadKeystore: (path: string) => { const dir = path.split('/').pop() as keyof typeof KEYS; m.loaded.push(dir); return KEYS[dir] } }))
vi.mock('@altananetwork/sdk', () => ({ signerFromPrivateKey: (key: string) => ({ key }) }))
vi.mock('./charters/signing-scope.js', () => ({
  signingFloor: () => '1', signingExecutors: () => ({ keel: addr('keel-watcher'), lattice: addr('lattice-executor'), bound: addr('bound-executor'), sluicegate: addr('sluicegate-executor') }),
  assertTestnetEndpoints: vi.fn(async () => undefined), testnetReceiptTransport: () => (() => ({})) as never,
  assertTestnetChain: vi.fn(async () => { m.chainChecks += 1 }),
  testnetAgentReady: (agent: string) => m.ready.includes(agent),
  keyDirFor: (_floor: string, agent: string) => ({ keel: 'keel-watcher', lattice: 'lattice-executor', bound: 'bound-executor', sluicegate: 'sluicegate-executor' })[agent],
}))
vi.mock('./charters/relay-guard.js', () => ({
  installRelayGuard: vi.fn((o: { inspect?: string[] }) => { m.guards.push(o.inspect ?? []); m.order.push('relay-guard') }),
  relayGuardInstalled: () => false,
}))
vi.mock('./charters/sessions.js', () => ({
  networkOf: () => ({ publicRpcUrl: 'https://example.invalid' }),
  altanaFor: vi.fn(async (_c: unknown, keel: { key?: string }, opts?: { lock?: unknown }) => {
    m.altanaKeelKey.push(keel.key)
    m.altanaLock.push(!!opts?.lock)
    return { createWallet: vi.fn(async ({ signer }: { signer: { key: `0x${string}` } }) => { const a = privateKeyToAccount(signer.key).address; m.wallets.push(a); m.order.push('wallet'); return { address: a } }) }
  }),
  sessionsOnce: vi.fn(async () => { m.sessionsOnce += 1; return { granted: 0, revoked: 0, failed: [], grantedCharters: [] } }),
  sessionGrantQueue: vi.fn(), sessionRevokeQueue: vi.fn(),
}))
vi.mock('./charters/v2/keys.js', () => ({
  v2GrantQueue: vi.fn(), v2RevokeQueue: vi.fn(), wantsSession: () => m.wants,
  previewV2: vi.fn(async () => { m.previews += 1; return { wouldGrant: [RANGE], wouldRecordNoSession: [], refused: [], wouldRevoke: [] } }),
  keysOnceV2: vi.fn(async (x: Record<string, unknown>) => { m.keysOnceV2.push(x); m.order.push('v2-pass'); return m.v2Result }),
  relayCheckV2: vi.fn(async () => { m.order.push('relay-check'); return m.relayCheckResult }) }))
vi.mock('./charters/pending.js', async (original) => ({ ...(await original<typeof import('./charters/pending.js')>()), pendingKeyWork: vi.fn(async () => { m.order.push('queues'); return m.pending }) }))

const work = (agents: string[], v1 = 0, grants = agents.map(() => ({ address: RANGE, kind: 4, executors: [], keyStatus: null as string | null }))) =>
  [{ chainId: 97, v1Grants: v1, v1Revokes: 0, v2Grants: grants.length, v2Revokes: 0, agents, grants }]
const granted = (charters: string[]) => ({ granted: charters.length, revoked: 0, skipped: 0, deferred: 0, failed: [], grantedCharters: charters })

async function pass(env: Record<string, string> = {}, argv: string[] = []) {
  vi.resetModules()
  delete process.env['CHARTERS_KEYS_EXPECT']
  Object.assign(process.env, { CHARTERS_CHAINS: '97', CHARTERS_ACT_ONLY: RANGE, CHARTERS_SESSION_MASTER: `0x${'6'.repeat(64)}`, CHARTERS_DIR: '/nonexistent', CHARTERS_DATABASE_URL: 'postgres://fixture', ...env })
  for (const [k, v] of Object.entries(env)) if (v === '') delete process.env[k] // '' means: not in the environment
  const argvBefore = process.argv
  process.argv = [...argvBefore.slice(0, 2), ...argv]
  const lines: Array<Record<string, unknown>> = []
  const spy = vi.spyOn(console, 'log').mockImplementation((s: string) => { lines.push(JSON.parse(s)) })
  const exit = vi.spyOn(process, 'exit').mockImplementation(((c?: number) => { lines.push({ event: 'process_exit', code: c }); return undefined as never }) as never)
  const err = vi.spyOn(console, 'error').mockImplementation((e: unknown) => { lines.push({ event: 'error', message: e instanceof Error ? e.message : String(e) }) })
  await import('./charters-keys')
  await vi.waitFor(() => { if (!lines.some((l) => l['event'] === 'keys_outcome' || l['event'] === 'process_exit')) throw new Error('pass still running') }, { timeout: 5000 })
  spy.mockRestore(); exit.mockRestore(); err.mockRestore(); process.argv = argvBefore
  const outcome = lines.find((l) => l['event'] === 'keys_outcome')
  return { lines, outcome, exitCode: process.exitCode }
}

describe('charters-keys unlocks only the admin keys its queued work needs', () => {
  beforeEach(() => { Object.assign(m, { pending: [], v2Result: granted([]), loaded: [], wallets: [], altanaKeelKey: [], sessionsOnce: 0, keysOnceV2: [], previews: 0, wants: true, chainChecks: 0, fileReads: [], fileWrites: [], order: [], lockBusy: false, lockStopping: false, lockLost: false, lockTaken: 0, lockReleased: 0, stopAt: '', altanaLock: [], guards: [], relayCheckResult: {}, ready: ['bound'] }); process.exitCode = undefined })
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

  it('a dry run is key-free and relay-free: no keystore, no Altana client, no wallet, no pass; and never reads as a grant', async () => {
    m.pending = work(['bound'])
    m.v2Result = granted([RANGE])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant', CHARTERS_SESSION_MASTER: '' }, ['--dry-run'])
    expect(m.loaded).toEqual([])
    expect(m.fileReads).not.toContain('charters.env') // the file that also holds the master is never opened
    expect(m.fileWrites).toEqual([]) // nothing written, not even keys-status.json
    expect(m.altanaKeelKey).toEqual([])
    expect(m.wallets).toEqual([])
    expect(m.keysOnceV2).toHaveLength(0)
    expect(m.sessionsOnce).toBe(0)
    expect(m.previews).toBe(1)
    expect(r.lines.find((l) => l['event'] === 'keys_preview')).toBeDefined()
    expect(r.outcome).toMatchObject({ dryRun: true, exit: 3 })
    expect(r.exitCode).toBe(3)
  })

  it('an idle dry run is secret-free and writes nothing either (no keys-status.json)', async () => {
    m.pending = work([])
    const r = await pass({ CHARTERS_SESSION_MASTER: '' }, ['--dry-run'])
    expect(r.outcome).toMatchObject({ idle: true, dryRun: true })
    expect(m.fileReads).not.toContain('charters.env')
    expect(m.fileWrites).toEqual([])
    expect(m.loaded).toEqual([])
  })

  it('a dry run refuses a master in its environment, and a missing database credential, before reading anything', async () => {
    m.pending = work(['bound'])
    const a = await pass({}, ['--dry-run'])
    expect(a.lines.find((l) => l['event'] === 'error')?.['message']).toMatch(/refuses a session master/)
    const b = await pass({ CHARTERS_SESSION_MASTER: '', CHARTERS_DATABASE_URL: '' }, ['--dry-run'])
    expect(b.lines.find((l) => l['event'] === 'error')?.['message']).toMatch(/needs CHARTERS_DATABASE_URL/)
    expect(m.previews).toBe(0)
    expect(m.fileReads).not.toContain('charters.env')
  })

  it('a real idle pass still records its status, and reads the master only when there is work', async () => {
    m.pending = work([])
    await pass({ CHARTERS_SESSION_MASTER: '' })
    expect(m.fileWrites).toEqual(['keys-status.json'])
    expect(m.loaded).toEqual([])
  })

  it('expected-grant mode: exactly a first Range grant on 97 goes ahead, strict (no fallback, no retry, no revocation)', async () => {
    m.pending = work(['bound'])
    m.v2Result = granted([RANGE])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' })
    expect(m.keysOnceV2[0]).toMatchObject({ strict: true, dryRun: false })
    expect(m.chainChecks).toBe(1)
    expect(r.exitCode).toBeUndefined()
  })

  const range = { address: RANGE, kind: 4, executors: [], keyStatus: null as string | null }
  it.each([
    ['another chain', { CHARTERS_CHAINS: '56,97' }, () => [...work(['bound']), { ...work(['bound'])[0]!, chainId: 56 }]],
    ['v1 work queued', {}, () => work(['keel', 'bound'], 1)],
    ['a revocation queued', {}, () => work(['bound']).map((p) => ({ ...p, v2Revokes: 1 }))],
    ['another Charter in the grant queue', {}, () => work(['bound'], 0, [range, { ...range, address: '0x2e442016810f4af8264ec3840a308f8dd997d125' }])],
    ['the Range Keeper missing from the queue', {}, () => work(['lattice'], 0, [{ ...range, address: '0xf21cd1f495df89dd37e77315e1a29a5d9cc122a8', kind: 3 }])],
    ['a retry of an earlier failed attempt', {}, () => work(['bound'], 0, [{ ...range, keyStatus: 'failed' }])],
  ] as const)('expected-grant mode refuses %s before any key, relay or write', async (_name, env, pending) => {
    m.pending = pending()
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant', ...env })
    expect(r.lines.find((l) => l['event'] === 'keys_expect_refused')).toBeDefined()
    expect(m.loaded).toEqual([])
    expect(m.altanaKeelKey).toEqual([])
    expect(m.keysOnceV2).toHaveLength(0)
    expect(r.outcome).toMatchObject({ exit: 3 })
    expect(r.exitCode).toBe(3)
  })

  it('expected-grant mode refuses a Charter that would get no session (its agent is not a named executor)', async () => {
    m.pending = work(['bound'])
    m.wants = false
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' })
    expect(r.lines.find((l) => l['event'] === 'keys_expect_refused')?.['reason']).toMatch(/no session/)
    expect(m.loaded).toEqual([])
  })

  it('on Server 02\'s testnet, work for an agent without a new key is deferred and named; no key is opened, the pass goes on', async () => {
    m.pending = work([], 1).map((p) => ({ ...p, agents: ['keel', 'lattice'] }))
    const r = await pass()
    expect(m.loaded).toEqual([])
    expect(m.altanaKeelKey).toEqual([undefined])
    expect(m.sessionsOnce).toBe(0)
    expect(r.lines.find((l) => l['event'] === 'keys_deferred_agents')).toMatchObject({ agents: ['keel', 'lattice'] })
  })

  it('once the new Loan Guard watcher key exists, v1 work unlocks it and nothing else', async () => {
    m.ready = ['bound', 'keel']
    m.pending = work([], 1).map((p) => ({ ...p, agents: ['keel'] }))
    await pass()
    expect(m.loaded).toEqual(['keel-watcher'])
    expect(m.sessionsOnce).toBe(1)
  })

  it('installs the relay guard before any key is unlocked; a relay check inspects the grant and revoke answers', async () => {
    m.pending = work(['bound'])
    await pass()
    expect(m.guards).toEqual([[]])
    expect(m.order.indexOf('relay-guard')).toBeLessThan(m.order.indexOf('assert:unlocking agent keys'))
  })

  it('a relay check asks for the grant answers with the guard inspecting them, grants nothing and exits 0 only when all passed', async () => {
    m.pending = work(['bound'])
    m.relayCheckResult = { checked: 1, passed: 1, failed: [] }
    const ok = await pass({ CHARTERS_KEYS_EXPECT: 'relay-check' })
    expect(m.guards).toEqual([['grant', 'revoke']])
    expect(m.order).toContain('relay-check')
    expect(m.order).not.toContain('v2-pass')
    expect(m.keysOnceV2).toEqual([])
    expect(ok.outcome).toMatchObject({ ok: true, granted: 0, exit: 0 })
    expect(ok.exitCode).toBeUndefined()
    process.exitCode = undefined
    for (const result of [{ checked: 1, passed: 0, failed: [{ charter: RANGE }] }, { checked: 0, passed: 0, failed: [] }]) {
      m.relayCheckResult = result
      const bad = await pass({ CHARTERS_KEYS_EXPECT: 'relay-check' })
      expect(bad.outcome).toMatchObject({ ok: false, granted: 0, exit: 2 })
      expect(bad.exitCode).toBe(2)
      process.exitCode = undefined
    }
  })

  it('a relay check is never a dry run', async () => {
    m.pending = work(['bound'])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'relay-check', CHARTERS_SESSION_MASTER: '' }, ['--dry-run'])
    expect(r.lines.some((l) => l['event'] === 'process_exit' && l['code'] === 1)).toBe(true)
    expect(m.loaded).toEqual([])
    expect(m.guards).toEqual([])
  })

  it('refuses an unknown CHARTERS_KEYS_EXPECT before reading any queue', async () => {
    m.pending = work(['bound'])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grants' })
    expect(r.lines.some((l) => l['event'] === 'process_exit' && l['code'] === 1)).toBe(true)
    expect(m.loaded).toEqual([])
  })

  it('the operator lock covers the whole pass: taken before any queue or record is read, checked before keys, wallets and the pass, released last', async () => {
    m.pending = work(['bound'])
    m.v2Result = granted([RANGE])
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' })
    expect(m.order).toEqual(['lock', 'hold-interrupted', 'queues', 'relay-guard', 'assert:unlocking agent keys', 'assert:wallet creation', 'wallet', 'v2-pass', 'release'])
    expect(m.keysOnceV2[0]!['lock']).toBeDefined() // the pass itself checks it before each claim and relay call
    expect(r.exitCode).toBeUndefined()
  })

  it('another procedure holds the lock: nothing is read, unlocked, created or sent, and the pass exits 4', async () => {
    m.pending = work(['bound'])
    m.lockBusy = true
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' })
    expect(m.order).toEqual(['lock'])
    expect(m.loaded).toEqual([])
    expect(m.wallets).toEqual([])
    expect(m.keysOnceV2).toHaveLength(0)
    expect(m.fileWrites).toEqual([])
    expect(r.outcome).toMatchObject({ ok: false, exit: 4 })
    expect(r.exitCode).toBe(4)
  })

  it('a dry run takes no lock', async () => {
    m.pending = work(['bound'])
    await pass({ CHARTERS_SESSION_MASTER: '' }, ['--dry-run'])
    expect(m.order).toEqual(['queues'])
  })

  it('a stop request (SIGTERM) before the chain: no wallet, no pass, exit 2, lock released', async () => {
    m.pending = work(['bound'])
    m.lockStopping = true
    const r = await pass()
    expect(m.wallets).toEqual([])
    expect(m.keysOnceV2).toHaveLength(0)
    expect(r.outcome).toMatchObject({ ok: false, exit: 2 })
    expect(m.lockReleased).toBe(1)
  })

  it('a stop arriving during the lock check before the relay wallet registration: no wallet, no pass, exit 2, lock released', async () => {
    m.pending = work(['bound'])
    m.stopAt = 'wallet creation'
    const r = await pass({ CHARTERS_KEYS_EXPECT: 'grant' })
    expect(m.order).toEqual(['lock', 'hold-interrupted', 'queues', 'relay-guard', 'assert:unlocking agent keys', 'assert:wallet creation', 'release'])
    expect(m.wallets).toEqual([])
    expect(m.keysOnceV2).toHaveLength(0)
    expect(r.outcome).toMatchObject({ ok: false, exit: 2 })
    expect(m.lockReleased).toBe(1)
  })

  it('the relay client is built with the operator lock, so a watcher wallet is registered only under it', async () => {
    m.pending = work([], 1).map((p) => ({ ...p, agents: ['keel'] }))
    await pass()
    expect(m.altanaLock).toEqual([true])
  })

  it('the lock lost after the queue read: no key unlocked, no wallet, no pass, the process exits 1', async () => {
    m.pending = work(['bound'])
    m.lockLost = true
    const r = await pass()
    expect(m.loaded).toEqual([])
    expect(m.wallets).toEqual([])
    expect(m.keysOnceV2).toHaveLength(0)
    expect(r.lines.some((l) => l['event'] === 'process_exit' && l['code'] === 1)).toBe(true) // the pass stops; PostgreSQL frees the lock as the process ends
  })
})
