import { beforeEach, describe, expect, it, vi } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'

// Offline: the relay client is a stub. Registering the watcher's account with the relay (createWallet) is a relay
// request, so altanaFor makes it only under the operator lock, after checking the lock and then the stop flag.
const KEY = `0x${'1'.repeat(64)}` as const
const KEEL = { key: KEY, address: privateKeyToAccount(KEY).address, master: `0x${'2'.repeat(64)}` as const }
const sdk = vi.hoisted(() => ({ order: [] as string[], createWallet: null as unknown as ReturnType<typeof vi.fn> }))
vi.mock('@altananetwork/sdk', async (original) => ({
  ...(await original<typeof import('@altananetwork/sdk')>()),
  createClient: vi.fn(() => ({ createWallet: sdk.createWallet })),
}))
import { altanaFor } from './sessions'
import { OperatorLockLost } from './operator-lock'

function lock(o: { stopAt?: string; lostAt?: string } = {}) {
  let stopping = false
  return {
    assertHeld: vi.fn(async (step: string) => { sdk.order.push(`assert:${step}`); if (step === o.stopAt) { await Promise.resolve(); stopping = true } if (step === o.lostAt) throw new OperatorLockLost(step) }),
    stopping: () => stopping,
  }
}

describe('the watcher wallet is registered with the relay only under the operator lock', () => {
  beforeEach(() => {
    sdk.order = []
    sdk.createWallet = vi.fn(async () => { sdk.order.push('createWallet'); return { address: KEEL.address } })
  })

  it('with the lock held: checked right before the registration, then registered once', async () => {
    await altanaFor([56], KEEL, { lock: lock() })
    expect(sdk.order).toEqual(['assert:v1 wallet creation', 'createWallet'])
  })

  it('without the lock: refused, nothing registered', async () => {
    await expect(altanaFor([56], KEEL)).rejects.toThrow('registering the watcher wallet with the relay needs the operator lock')
    expect(sdk.createWallet).not.toHaveBeenCalled()
  })

  it('a stop arriving during the lock check: the registration is not made', async () => {
    await expect(altanaFor([56], KEEL, { lock: lock({ stopAt: 'v1 wallet creation' }) })).rejects.toThrow('a stop was requested before the relay wallet was created: nothing sent')
    expect(sdk.createWallet).not.toHaveBeenCalled()
  })

  it('the lock lost: the registration is not made', async () => {
    await expect(altanaFor([56], KEEL, { lock: lock({ lostAt: 'v1 wallet creation' }) })).rejects.toBeInstanceOf(OperatorLockLost)
    expect(sdk.createWallet).not.toHaveBeenCalled()
  })

  it('a session-only client (no watcher key) contacts no relay and needs no lock', async () => {
    await altanaFor([56], { address: KEEL.address, master: KEEL.master })
    expect(sdk.order).toEqual([])
  })
})
