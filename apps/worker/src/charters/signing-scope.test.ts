import { V2, gridBandFactoryAbi } from '@marque/charters'
import { createPublicClient, fallback, getAbiItem, padHex, toEventSelector } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { assertTestnetRelay, checkTestnetCharter, signingFloor, testnetReceiptTransport } from './signing-scope'

const dedicatedTestnet = {
  CHARTERS_S02_TESTNET: '1',
  CHARTERS_CHAINS: '97',
  CHARTERS_DATABASE_URL: 'fixture-only',
  CHARTERS_CUTOVER_BLOCK: '100',
}

describe('Server 02 Charter scope', () => {
  it('leaves the existing observer unchanged', () => {
    expect(signingFloor(56, {})).toBe('0')
    expect(signingFloor(97, {})).toBe('0')
  })

  it('requires exactly testnet and a reviewed starting block', () => {
    expect(signingFloor(97, dedicatedTestnet)).toBe('100')
    expect(() => signingFloor(56, dedicatedTestnet)).toThrow('exactly chain 97')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_CHAINS: '56,97' })).toThrow('exactly chain 97')
    for (const block of ['', '0', '-1', '1.2', '0100']) {
      expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_CUTOVER_BLOCK: block })).toThrow('approved cutover block')
    }
  })

  it('refuses the marketplace database or admin keys in the watcher', () => {
    expect(() => signingFloor(97, { ...dedicatedTestnet, DATABASE_URL: 'fixture-only' })).toThrow('dedicated database')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_DATABASE_URL: '' })).toThrow('dedicated database')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_KEYS_IN_WORKER: '1' })).toThrow('separate key process')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_ALTANA_KINDS: 'loan,yield' })).toThrow('direct executor')
  })

  it('requires chain 97 capabilities from the relay', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    try {
      fetch.mockResolvedValueOnce(Response.json({ result: { '0x38': { contracts: {} } } }))
      await expect(assertTestnetRelay('https://fixture.invalid')).rejects.toThrow('chain 97')
      fetch.mockResolvedValueOnce(Response.json({ result: { '0x61': { contracts: {} } } }))
      await expect(assertTestnetRelay('https://fixture.invalid')).resolves.toBeUndefined()
      expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)).params).toEqual([['0x61']])
    } finally { fetch.mockRestore() }
  })

  it('uses the next configured RPC when the first replies with a null receipt', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    try {
      fetch.mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: null }))
      const actual = { transactionHash: `0x${'0'.repeat(64)}` as const }
      fetch.mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 2, result: actual }))
      const transport = fallback(['https://first.fixture.invalid', 'https://second.fixture.invalid'].map(testnetReceiptTransport))
      const client = createPublicClient({ transport })
      expect(await client.request({ method: 'eth_getTransactionReceipt', params: [actual.transactionHash] })).toEqual(actual)
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { fetch.mockRestore() }
  })

  it('requires factory membership after the cutover, a live expiry and a named executor', async () => {
    const charter = '0x0000000000000000000000000000000000000011' as const
    const executor = '0x0000000000000000000000000000000000000022' as const
    const createdTx = `0x${'0'.repeat(64)}`
    const input = { floor: '100', charter, kind: 'grid', createdTx, executor, expiry: 300 } as const
    const verifiedFactory = V2[97].gridFactory!
    const getChainId = vi.fn(async () => 97)
    const results = { member: true, factory: verifiedFactory, ended: false, allowed: true, expiry: 300n }
    const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === 'isCharter') return results.member
      const byFunction: Record<string, unknown> = {
        factory: results.factory, ended: results.ended, isExecutor: results.allowed, expiresAt: results.expiry,
      }
      return byFunction[functionName]
    })
    const anchor = `0x${'a'.repeat(64)}`
    const selector = toEventSelector(getAbiItem({ abi: gridBandFactoryAbi, name: 'Created' }))
    const receipt = { blockNumber: 104n, blockHash: anchor, status: 'success', logs: [
      { address: verifiedFactory, topics: [selector, padHex(executor, { size: 32 }), padHex(charter, { size: 32 })] },
    ] }
    const getTransactionReceipt = vi.fn(async () => receipt)
    const getBlock = vi.fn(async (opts?: { blockNumber?: bigint }) => ({ number: opts?.blockNumber ?? 120n, timestamp: 200n, hash: anchor }))
    const client = { getChainId, getBlock, getTransactionReceipt, readContract } as unknown as Parameters<typeof checkTestnetCharter>[0]
    await expect(checkTestnetCharter(client, input)).resolves.toBeUndefined()
    expect(getBlock).toHaveBeenCalledWith({ blockNumber: 104n })
    for (const change of [{ blockNumber: 99n }, { logs: [] }, { status: 'reverted' }]) {
      getTransactionReceipt.mockResolvedValueOnce({ ...receipt, ...change })
      await expect(checkTestnetCharter(client, input)).rejects.toThrow('creation receipt')
    }
    getTransactionReceipt.mockResolvedValueOnce({ ...receipt, blockHash: '0xinvalid' })
    await expect(checkTestnetCharter(client, input)).rejects.toThrow('no longer canonical')
    for (const change of [{ member: false }, { factory: charter }, { ended: true }, { allowed: false }, { expiry: 200n }]) {
      const saved = { ...results }
      Object.assign(results, change)
      await expect(checkTestnetCharter(client, input)).rejects.toThrow('factory, cutover, expiry or executor')
      Object.assign(results, saved)
    }
    await expect(checkTestnetCharter(client, { ...input, expiry: 301 })).rejects.toThrow('expiry')
    readContract.mockClear()
    getChainId.mockResolvedValueOnce(56)
    await expect(checkTestnetCharter(client, input)).rejects.toThrow('chain 97')
    expect(readContract).not.toHaveBeenCalled()
  })
})

describe('the 11 Dec testnet executors are quarantined on Server 02', () => {
  it('never returns keel-watcher, lattice-executor or bound-executor there; each agent has its new folder or none', async () => {
    const { keyDirFor, testnetAgentReady, QUARANTINED_TESTNET_KEY_DIRS, NEW_TESTNET_LOAN_WATCHER, NEW_TESTNET_GRID_EXECUTOR } = await import('./signing-scope')
    for (const agent of ['keel', 'lattice', 'bound', 'sluicegate'] as const) {
      let dir: string | null = null
      try { dir = keyDirFor('1', agent) } catch (e) { expect(String(e)).toMatch(/quarantined|not made yet/) }
      if (dir !== null) expect(QUARANTINED_TESTNET_KEY_DIRS.has(dir)).toBe(false)
      expect(dir !== null).toBe(testnetAgentReady(agent))
    }
    expect(keyDirFor('1', 'bound')).toBe('bound-executor-2')
    if (testnetAgentReady('keel')) expect(keyDirFor('1', 'keel')).toBe('keel-watcher-2')
    if (testnetAgentReady('lattice')) expect(keyDirFor('1', 'lattice')).toBe('lattice-executor-2')
    expect(testnetAgentReady('keel')).toBe(!/^0x0{40}$/.test(NEW_TESTNET_LOAN_WATCHER))
    expect(testnetAgentReady('lattice')).toBe(!/^0x0{40}$/.test(NEW_TESTNET_GRID_EXECUTOR))
    expect(testnetAgentReady('sluicegate')).toBe(false)
    expect(keyDirFor('0', 'bound')).toBe('bound-executor') // the local (non-Server 02) map is unchanged
    expect(keyDirFor('0', 'keel')).toBe('keel-watcher')
  })
})
