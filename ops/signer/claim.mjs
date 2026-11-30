// After an identity has been transferred to this service's new wallet, makes that wallet the identity's payment wallet.
//   node claim.mjs KEY CHAIN KEY_FOLDER STATE_FOLDER      run by a timer, as the service's own user
// A transfer always clears the payment wallet, and only the new owner can set it, so this has to run where the key is.
// It takes no requests. It can send one kind of transaction only: setAgentWallet on the identity registry, for the
// identity listed below, naming this wallet. It opens the key only once the chain shows that this wallet owns the
// identity. Output: WAITING (nothing to do yet), DONE, or FAIL.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, fallback, getAddress, http, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bsc, bscTestnet } from 'viem/chains'
import { loadKeystore } from '../../packages/commerce/src/keystore.ts'

const NETWORKS = {
  56: { chain: bsc, registry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
    ids: { keel: 341556n, bound: 341553n, lattice: 341554n, sluicegate: 341555n, redcell: 341557n, tidemark: 358786n } },
  97: { chain: bscTestnet, registry: '0x8004A818BFB912233c491871b3d84c89A494BD9e',
    ids: { keel: 2238n, bound: 2234n, lattice: 2236n, sluicegate: 2237n, redcell: 2239n, tidemark: 2495n } },
}
const TESTNET_RPCS = ['https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://bsc-testnet-rpc.publicnode.com']
const MAX_GAS_PRICE = 3_000_000_000n, MAX_GAS = 250_000n, MAX_SENDS = 5
const abi = parseAbi([
  'function ownerOf(uint256) view returns (address)', 'function getAgentWallet(uint256) view returns (address)',
  'function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)',
])
const end = (word, text, code = 0) => { console.log(`${word}: ${text}`); process.exit(code) }

const [key, chainText, keyDir, stateDir] = process.argv.slice(2)
const net = Object.hasOwn(NETWORKS, chainText ?? '') ? NETWORKS[chainText] : undefined
const id = net && Object.hasOwn(net.ids, key) ? net.ids[key] : undefined
if (process.argv.length !== 6 || typeof id !== 'bigint') end('FAIL', 'unknown identity', 1)
if (process.getuid() === 0) end('FAIL', 'never run this as root', 1)
const doneFile = join(stateDir, 'claim.done'), sendsFile = join(stateDir, 'claim.sends')
if (existsSync(doneFile)) end('DONE', 'already finished')
const files = readdirSync(join(keyDir, 'wallets')).filter((f) => /^0x[0-9a-fA-F]{40}\.json$/.test(f))
if (files.length !== 1) end('FAIL', 'expected exactly one keystore', 1)
const me = getAddress(files[0].slice(0, 42))

const urls = chainText === '56' ? (process.env.BSC_RPC_URLS ?? '').split(',').map((u) => u.trim()).filter(Boolean) : TESTNET_RPCS
if (!urls.length) end('FAIL', 'no RPC address is set', 1)
const transport = fallback(urls.map((u) => http(u, { timeout: 15_000, retryCount: 1 })))
const pub = createPublicClient({ chain: net.chain, transport, cacheTime: 0 })
const read = (functionName) => pub.readContract({ address: net.registry, abi, functionName, args: [id] })
const label = `${key} identity #${id} on chain ${chainText}`

try {
  if (await pub.getChainId() !== net.chain.id) end('FAIL', 'the RPC is on another network', 1)
  if (getAddress(await read('ownerOf')) !== me) end('WAITING', `${label} has not been transferred to this wallet`)
  if (getAddress(await read('getAgentWallet')) === me) { writeFileSync(doneFile, `${new Date().toISOString()}\n`); end('DONE', `${label} pays this wallet`) }
  const [latest, pending, gasPrice, block] = await Promise.all([
    pub.getTransactionCount({ address: me, blockTag: 'latest' }), pub.getTransactionCount({ address: me, blockTag: 'pending' }),
    pub.getGasPrice(), pub.getBlock(),
  ])
  if (pending > latest) end('WAITING', `${label}: a transaction from this wallet is still pending`)
  if (gasPrice > MAX_GAS_PRICE) end('WAITING', `${label}: the gas price is above the limit`)
  // Not funded yet: wait, without opening the key or using up a try.
  if (await pub.getBalance({ address: me }) < MAX_GAS * gasPrice) end('WAITING', `${label}: this wallet does not have enough BNB for gas yet`)
  const sends = existsSync(sendsFile) ? Number(readFileSync(sendsFile, 'utf8')) : 0
  if (!Number.isInteger(sends) || sends >= MAX_SENDS) end('FAIL', `${label}: the limit of ${MAX_SENDS} tries was reached`, 1)

  const account = privateKeyToAccount(loadKeystore(keyDir))
  if (account.address !== me) end('FAIL', 'the key does not match its file name', 1)
  // The registry refuses a deadline more than 5 minutes ahead.
  const deadline = block.timestamp + 240n
  const signature = await account.signTypedData({
    domain: { name: 'ERC8004IdentityRegistry', version: '1', chainId: net.chain.id, verifyingContract: net.registry },
    types: { AgentWalletSet: [{ name: 'agentId', type: 'uint256' }, { name: 'newWallet', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }] },
    primaryType: 'AgentWalletSet', message: { agentId: id, newWallet: me, owner: me, deadline },
  })
  const call = { account, address: net.registry, abi, functionName: 'setAgentWallet', args: [id, me, deadline, signature] }
  await pub.simulateContract(call)
  const gas = (await pub.estimateContractGas(call)) * 12n / 10n
  if (gas > MAX_GAS) end('FAIL', `${label}: the gas estimate is above the limit`, 1)
  writeFileSync(sendsFile, String(sends + 1)) // counted before sending, so a crash cannot lead to endless tries
  const hash = await createWalletClient({ account, chain: net.chain, transport }).writeContract({ ...call, gas, gasPrice, nonce: latest })
  console.log(`SENT: ${label}, transaction ${hash}`)
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 })
  if (receipt.status !== 'success') end('FAIL', `${label}: transaction ${hash} failed`, 1)
  if (getAddress(await read('getAgentWallet')) !== me) end('WAITING', `${label}: sent, but the RPC does not show it yet`)
  writeFileSync(doneFile, `${hash}\n`)
  end('DONE', `${label} pays this wallet, transaction ${hash}`)
} catch (e) {
  // Only the error's class name is printed: its text could include request data.
  end('FAIL', `${label}: ${e?.constructor?.name ?? 'error'}. Nothing more was done.`, 1)
}
