import {
  CHARTER_CHAINS, EXECUTORS, OPEN_KINDS, V2, charterFactoryAbi, gridBandFactoryAbi,
  loanGuardFactoryV2Abi, rangeKeeperFactoryAbi, yieldSweepFactoryAbi, type CharterChainId, type CharterKind,
} from '@marque/charters'
import { createPublicClient, getAbiItem, http, isAddress, padHex, parseAbi, toEventSelector, type Address, type Hex, type PublicClient, type Transport } from 'viem'

/**
 * Server 02's testnet executors. Each is a new key in its own folder, made on Server 02 for path P-B (orchestrator, 31
 * Dec 2026), because reuse of the 11 Dec executors cannot be shown safe (their relay set-up was signed without checking
 * what it committed to, and it has no expiry). The 11 Dec Keel, Lattice and Bound are quarantined: their key folders are
 * never opened by any process here (QUARANTINED_TESTNET_KEY_DIRS), so they can neither sign nor be registered again.
 * A new key that is not made yet is the zero address: its agent's work is deferred and its folder is never opened.
 */
export const NEW_TESTNET_RANGE_EXECUTOR = '0xEbF76237C0285caF66d02787629398C22963BEa2' // Server 02 keygen paste, 31 Dec 2026 07:49 UTC (bound-executor-2)
export const NEW_TESTNET_LOAN_WATCHER = '0xC3D7A95Ce2fC1f12E93Da47410c7BA5f902EfC3b' // keel-watcher-2, Server 02 keygen 31 Dec 2026 09:15 UTC
export const NEW_TESTNET_GRID_EXECUTOR = '0x87262938E94b17a9144d9Df1D38B13a8a15dC765' // lattice-executor-2, Server 02 keygen 31 Dec 2026 09:15 UTC
const SERVER02_TESTNET_EXECUTORS = {
  keel: NEW_TESTNET_LOAN_WATCHER,
  lattice: NEW_TESTNET_GRID_EXECUTOR,
  bound: NEW_TESTNET_RANGE_EXECUTOR,
  sluicegate: '0x6D9B2CEF7A97457eC820c0b246E5568741F71231',
  backup: '0x6aB2263D86019a7c79Ce4aBc7ebe7cbE04F07c9b',
} as const satisfies Record<keyof typeof EXECUTORS, string>
/** The 11 Dec testnet executors: never an executor for a new Charter, never loaded. */
export const QUARANTINED_TESTNET_EXECUTORS = {
  keel: '0x0700786a37d54114F4632e84885E0c60a685c075',
  lattice: '0x2cE832635747D72967325C3a80E6436e05556692',
  bound: '0x788aB81E9EBEAcAa6e9a3FE5db072d0D692eAc5D',
} as const
const unset = (a: string) => /^0x0{40}$/.test(a)

export function signingExecutors(floor: string): Readonly<typeof EXECUTORS> {
  if (floor === '0') return EXECUTORS
  if (unset(SERVER02_TESTNET_EXECUTORS.bound)) throw new Error('the new testnet Range executor is not set yet (Server 02 keygen paste)')
  return SERVER02_TESTNET_EXECUTORS as unknown as Readonly<typeof EXECUTORS>
}

/** The keystore folder of each agent under CHARTERS_DIR. On Server 02's testnet each is the new folder. */
const KEY_DIRS = { keel: 'keel-watcher', lattice: 'lattice-executor', bound: 'bound-executor', sluicegate: 'sluicegate-executor' } as const
const SERVER02_TESTNET_KEY_DIRS = { ...KEY_DIRS, keel: 'keel-watcher-2', lattice: 'lattice-executor-2', bound: 'bound-executor-2' } as const
export const QUARANTINED_TESTNET_KEY_DIRS: ReadonlySet<string> = new Set(['keel-watcher', 'lattice-executor', 'bound-executor'])
/** On Server 02's testnet: whether this agent has a new key at all (Sluicegate has none there). */
export function testnetAgentReady(agent: keyof typeof KEY_DIRS): boolean {
  return agent !== 'sluicegate' && !unset(SERVER02_TESTNET_EXECUTORS[agent])
}
export function keyDirFor(floor: string, agent: keyof typeof KEY_DIRS): string {
  const dir = (floor === '0' ? KEY_DIRS : SERVER02_TESTNET_KEY_DIRS)[agent]
  if (floor !== '0' && QUARANTINED_TESTNET_KEY_DIRS.has(dir)) throw new Error(`the ${agent} key is quarantined on Server 02's testnet (an 11 Dec executor): it is never loaded`)
  if (floor !== '0' && !testnetAgentReady(agent)) throw new Error(`the ${agent} key on Server 02's testnet is not made yet: its folder is never opened`)
  return dir
}

export async function assertTestnetChain(client: { getChainId(): Promise<number> }) {
  const actual = await client.getChainId().catch(() => null)
  if (actual !== 97) throw new Error('a Charter RPC did not verify as chain 97')
}

/** Prove every real endpoint individually. A healthy primary does not vouch for a fallback. */
export async function assertTestnetEndpoints(urls: readonly string[]) {
  await Promise.all([...new Set(urls)].map((url) =>
    assertTestnetChain(createPublicClient({ transport: http(url, { timeout: 8000, retryCount: 0 }) })),
  ))
}

/** An RPC returning a null receipt should not prevent the next verified fallback from answering. */
export function testnetReceiptTransport(url: string): Transport {
  const transport = http(url, { timeout: 20_000, retryCount: 1 })
  return (options) => {
    const node = transport(options)
    const request = async (...[args, requestOptions]: Parameters<typeof node.request>) => {
      const result = await node.request(args, requestOptions)
      if (args.method === 'eth_getTransactionReceipt' && result === null) throw new Error('the Testnet RPC has no receipt')
      return result
    }
    return { ...node, request: request as typeof node.request }
  }
}

/** Altana's relay uses chain-keyed capabilities in place of eth_chainId. */
export async function assertTestnetRelay(url: string) {
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'wallet_getCapabilities', params: [['0x61']] }),
    })
    const payload = await response.json() as { result?: Record<string, { contracts?: unknown }>; error?: unknown }
    if (response.ok && !payload.error && Object.keys(payload.result ?? {}).join(',') === '0x61' &&
        payload.result?.['0x61']?.contracts) return
  } catch { /* Do not log endpoints or upstream error bodies. */ }
  throw new Error('the Charter relay did not verify its chain 97 capabilities')
}

const factoryAbi = parseAbi(['function isGuard(address) view returns (bool)', 'function isCharter(address) view returns (bool)'])
const instanceAbi = parseAbi([
  'function factory() view returns (address)', 'function expiresAt() view returns (uint64)',
  'function ended() view returns (bool)', 'function isExecutor(address) view returns (bool)',
])
const created = {
  v1: toEventSelector(getAbiItem({ abi: charterFactoryAbi, name: 'GuardCreated' })),
  loan: toEventSelector(getAbiItem({ abi: loanGuardFactoryV2Abi, name: 'Created' })),
  yield: toEventSelector(getAbiItem({ abi: yieldSweepFactoryAbi, name: 'Created' })),
  grid: toEventSelector(getAbiItem({ abi: gridBandFactoryAbi, name: 'Created' })),
  range: toEventSelector(getAbiItem({ abi: rangeKeeperFactoryAbi, name: 'Created' })),
}

/** Prove the creation receipt and the current Charter state, without needing old archive state. */
export async function checkTestnetCharter(client: Pick<PublicClient, 'getChainId' | 'getBlock' | 'getTransactionReceipt' | 'readContract'>, input: {
  floor: string; kind: CharterKind | 'v1'; charter: string; createdTx: string; executor: Address; expiry?: number
}): Promise<void> {
  if (input.floor === '0') return
  if (!isAddress(input.charter) || !/^0x[0-9a-f]{64}$/i.test(input.createdTx)) throw new Error('the Charter address or creation transaction is invalid')
  await assertTestnetChain(client)
  const cutover = BigInt(input.floor)
  const factories = V2[97]
  const factory = input.kind === 'v1' ? CHARTER_CHAINS[97].factory
    : { loan: factories.loanFactory, yield: factories.yieldFactory, grid: factories.gridFactory, range: factories.rangeFactory }[input.kind]
  const block = await client.getBlock()
  if (!factory || block.number < cutover) throw new Error('the Charter factory or cutover block is unavailable')
  const charter = input.charter
  const receipt = await client.getTransactionReceipt({ hash: input.createdTx as Hex })
  const creation = receipt.logs.some((log) => log.address.toLowerCase() === factory.toLowerCase() &&
    log.topics[0] === created[input.kind] && log.topics[2]?.toLowerCase() === padHex(charter.toLowerCase() as Address, { size: 32 }))
  if (receipt.status !== 'success' || receipt.blockNumber < cutover || receipt.blockNumber > block.number || !creation) {
    throw new Error('the Charter creation receipt did not match the factory and cutover')
  }
  const anchor = receipt.blockNumber === block.number ? block : await client.getBlock({ blockNumber: receipt.blockNumber })
  if (anchor.hash !== receipt.blockHash) throw new Error('the Charter creation receipt is no longer canonical')
  const membership = { address: factory, abi: factoryAbi, functionName: input.kind === 'v1' ? 'isGuard' : 'isCharter', args: [charter] } as const
  const instance = { address: charter, abi: instanceAbi, blockNumber: block.number } as const
  const named = input.kind !== 'v1' && !OPEN_KINDS.has(input.kind)
  const [member, actualFactory, expiry, ended, allowed] = await Promise.all([
    client.readContract({ ...membership, blockNumber: block.number }),
    client.readContract({ ...instance, functionName: 'factory' }),
    client.readContract({ ...instance, functionName: 'expiresAt' }),
    client.readContract({ ...instance, functionName: 'ended' }),
    named ? client.readContract({ ...instance, functionName: 'isExecutor', args: [input.executor] }) : true,
  ])
  if (!member || actualFactory.toLowerCase() !== factory.toLowerCase() || ended ||
      expiry <= block.timestamp || !allowed || (input.expiry !== undefined && BigInt(input.expiry) !== expiry)) {
    throw new Error('the Charter failed the factory, cutover, expiry or executor check')
  }
}

/** Server 02 acts only on Testnet Charters created at or after the approved cutover block. */
export function signingFloor(chainId: CharterChainId, env = process.env): string {
  const flag = env['CHARTERS_S02_TESTNET']
  if (flag === undefined) return '0'
  if (flag !== '1' || chainId !== 97 || env['CHARTERS_CHAINS'] !== '97') {
    throw new Error('Server 02 Charter signing requires exactly chain 97')
  }
  if (!env['CHARTERS_DATABASE_URL'] || env['DATABASE_URL'] ||
      (env['CHARTERS_KEYS_IN_WORKER'] ?? '0') !== '0') {
    throw new Error('Server 02 Charter signing requires a dedicated database and separate key process')
  }
  if ((env['CHARTERS_ALTANA_KINDS'] ?? 'loan,grid,range').split(',').some((kind) =>
    !['loan', 'grid', 'range'].includes(kind))) {
    throw new Error('Server 02 Yield Sweep uses its direct executor')
  }
  const block = env['CHARTERS_CUTOVER_BLOCK'] ?? ''
  if (!/^[1-9][0-9]{0,17}$/.test(block)) throw new Error('Server 02 Charter signing requires the approved cutover block')
  return block
}
