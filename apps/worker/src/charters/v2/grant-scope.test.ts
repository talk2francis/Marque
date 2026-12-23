import { describe, expect, it, vi } from 'vitest'
import { KIND_BY_CODE, AGENT_FOR_KIND, type CharterKind } from '@marque/charters'

// Offline: the database, chain reads and the Altana client are stubs. Pins what a v2 key pass asks the SDK for, so a
// change of SDK or of this code cannot widen a session beyond act() on its own charter, add a call, or execute.
const charter = '0x2e442016810f4AF8264eC3840A308f8Dd997D125'
const loanCode = Number(Object.entries(KIND_BY_CODE).find(([, k]) => k === 'loan')![0])
const dbx = vi.hoisted(() => ({ calls: 0, execute: vi.fn() }))
vi.mock('@marque/db', () => ({ chartersDb: () => ({ execute: dbx.execute }) }))
vi.mock('../signing-scope.js', async (original) => ({
  ...(await original<typeof import('../signing-scope.js')>()),
  checkTestnetCharter: vi.fn(async () => undefined), assertTestnetChain: vi.fn(async () => undefined),
}))
import { derivedSessionKey, keysOnceV2 } from './keys'

describe('a v2 key pass asks for exactly one act() session', () => {
  it('grants act() on the charter only, with a native fee cap, expiry and KeyStore registration, and executes nothing', async () => {
    const expires = new Date(Date.now() + 3 * 86_400_000).toISOString()
    dbx.execute.mockImplementation(async () => {
      dbx.calls += 1
      if (dbx.calls === 1) return { rows: [{ address: charter, kind: loanCode, executors: [], created_tx: `0x${'a'.repeat(64)}`, expires_at: expires }] }
      if (dbx.calls === 2) return { rows: [{ stamp: '2026-12-23T10:00:00.000001Z' }] } // the atomic claim took the row
      return { rows: [{ guard: charter }] } // the fenced result write found the row as the claim left it
    })
    // The relay must register the session key derived for this charter (a different key is held, never registered).
    const publicKey = derivedSessionKey(`0x${'6'.repeat(64)}`, 97, 'loan', charter).publicKey
    const altana = {
      grantSession: vi.fn(async () => ({ publicKey, transactionHash: `0x${'b'.repeat(64)}`, permissions: {}, expiry: 0 })),
      registerSessionKey: vi.fn(), revokeSession: vi.fn(), execute: vi.fn(), createWallet: vi.fn(),
    }
    // KeyStore: not shown before the grant (a shown key is held, never granted again), shown after it.
    const client = { readContract: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true) }
    const kind: CharterKind = 'loan'
    const admin = { agent: AGENT_FOR_KIND[kind], key: `0x${'4'.repeat(64)}` as const, address: `0x${'5'.repeat(40)}` as const }
    const out = await keysOnceV2({
      client: client as never, altana: altana as never, chainId: 97, master: `0x${'6'.repeat(64)}`,
      admins: new Map([[admin.agent, admin]]), altanaKinds: new Set<CharterKind>([kind]), dryRun: false, lock: { assertHeld: async () => undefined, stopping: () => false }, log: () => undefined,
    })
    expect(out.granted).toBe(1)
    expect(altana.grantSession).toHaveBeenCalledTimes(1)
    const opts = (altana.grantSession.mock.calls[0] as unknown as [Record<string, unknown>])[0]
    expect(opts['chainId']).toBe(97)
    expect(opts['register']).toBe(true)
    expect(opts['expiry']).toBe(Math.floor(new Date(expires).getTime() / 1000))
    expect(opts['permissions']).toEqual({ calls: [{ to: charter, signature: 'act()' }], spend: [{ limit: 5_000_000_000_000_000n, period: 'day' }] })
    expect(Object.keys(opts).sort()).toEqual(['chainId', 'expiry', 'permissions', 'register', 'sessionSigner', 'signer', 'wallet'])
    expect(altana.execute).not.toHaveBeenCalled()
    expect(altana.revokeSession).not.toHaveBeenCalled()
    expect(altana.createWallet).not.toHaveBeenCalled()
  })
})
