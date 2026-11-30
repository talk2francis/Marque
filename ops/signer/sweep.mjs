// Sends one approved amount from one old wallet to the new wallet that replaced it.   Run by sweep.sh as signer-retiring.
//   node sweep.mjs KEY_FOLDER DESTINATION ASSET AMOUNT_RAW [STATE_FILE]    with no STATE_FILE it is a dry run and sends nothing
// sweep.sh takes the destination from the list that the key command wrote. The key is opened only when sending, and only
// after every check on the chain has passed. STATE_FILE is created just before sending, and nothing is sent if it exists.
import { closeSync, existsSync, openSync, readdirSync, writeSync, fsyncSync } from 'node:fs'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, encodeFunctionData, fallback, formatUnits, getAddress, http, isAddress, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bsc } from 'viem/chains'
import { loadKeystore } from '../../packages/commerce/src/keystore.ts'

const TOKENS = { U: '0xcE24439F2D9C6a2289F741120FE202248B666666', USDT: '0x55d398326f99059fF775485246999027B3197955' }
const MAX_GAS_PRICE = 3_000_000_000n, TOKEN_GAS = 120_000n
const abi = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)'])
const end = (word, text, code = 0) => { console.log(`${word}: ${text}`); process.exit(code) }

const [dir, toText, asset, amountText, stateFile] = process.argv.slice(2)
if (process.getuid() === 0) end('FAIL', 'never run this as root', 1)
if (!(process.argv.length === 6 || process.argv.length === 7)) end('FAIL', 'wrong options', 1)
if (!isAddress(toText ?? '') || !(asset === 'BNB' || Object.hasOwn(TOKENS, asset)) || !/^[1-9][0-9]{0,27}$/.test(amountText ?? '')) end('FAIL', 'the destination, asset or amount is not valid', 1)
const to = getAddress(toText), amount = BigInt(amountText), token = asset === 'BNB' ? null : getAddress(TOKENS[asset])
if (stateFile && existsSync(stateFile)) end('FAIL', 'this row was already used. Check the chain before doing anything else', 1)
const files = readdirSync(join(dir, 'wallets')).filter((f) => /^0x[0-9a-f]{40}\.json$/.test(f))
if (files.length !== 1) end('FAIL', 'expected exactly one keystore', 1)
const from = getAddress(files[0].slice(0, 42))
if (from === to) end('FAIL', 'the old and new wallets are the same', 1)
const urls = (process.env.BSC_RPC_URLS ?? '').split(',').map((u) => u.trim()).filter(Boolean)
if (!urls.length) end('FAIL', 'no RPC address is set', 1)
const transport = fallback(urls.map((u) => http(u, { timeout: 15_000, retryCount: 1 })))
const pub = createPublicClient({ chain: bsc, transport, cacheTime: 0 })
const what = `${formatUnits(amount, 18)} ${asset} from ${from} to ${to}`

try {
  if (await pub.getChainId() !== 56) end('FAIL', 'the RPC is on another network', 1)
  // The new wallet must be a plain wallet, with no contract code.
  if (((await pub.getCode({ address: to })) ?? '0x') !== '0x') end('FAIL', 'the destination is a contract', 1)
  const balanceOf = (who) => (token ? pub.readContract({ address: token, abi, functionName: 'balanceOf', args: [who] }) : pub.getBalance({ address: who }))
  const [balance, bnb, gasPrice, latest, pending] = await Promise.all([
    balanceOf(from), pub.getBalance({ address: from }), pub.getGasPrice(),
    pub.getTransactionCount({ address: from, blockTag: 'latest' }), pub.getTransactionCount({ address: from, blockTag: 'pending' }),
  ])
  if (pending !== latest) end('FAIL', `${what}: a transaction from the old wallet is still pending`, 1)
  if (gasPrice > MAX_GAS_PRICE) end('FAIL', `${what}: the gas price is above the limit`, 1)
  if (balance < amount) end('FAIL', `${what}: the old wallet holds less than this (${formatUnits(balance, 18)})`, 1)
  const call = token
    ? { to: token, data: encodeFunctionData({ abi, functionName: 'transfer', args: [to, amount] }), value: 0n }
    : { to, value: amount }
  if (token) {
    const { result } = await pub.simulateContract({ account: from, address: token, abi, functionName: 'transfer', args: [to, amount] })
    if (result !== true) end('FAIL', `${what}: the token refused the transfer`, 1)
  }
  const gas = token ? TOKEN_GAS : 21_000n
  if ((await pub.estimateGas({ account: from, ...call })) > gas) end('FAIL', `${what}: it needs more gas than the limit`, 1)
  if (bnb < gas * gasPrice + (token ? 0n : amount)) end('FAIL', `${what}: not enough BNB for the gas limit`, 1)
  if (!stateFile) end('DRY RUN', `${what}: every check passed. Nothing was sent and the key was not opened`)

  const account = privateKeyToAccount(loadKeystore(dir))
  if (account.address !== from) end('FAIL', 'the key does not match its file name', 1)
  const before = await balanceOf(to)
  const fd = openSync(stateFile, 'wx', 0o400) // fails if it exists, so a row can only ever be sent once
  writeSync(fd, `${new Date().toISOString()} ${what} nonce ${latest}\n`); fsyncSync(fd)
  const hash = await createWalletClient({ account, chain: bsc, transport }).sendTransaction({ ...call, gas, gasPrice, nonce: latest })
  writeSync(fd, `${hash}\n`); fsyncSync(fd); closeSync(fd)
  console.log(`SENT: ${hash}`)
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 })
  if (receipt.status !== 'success') end('FAIL', `${what}: transaction ${hash} failed. Don't send it again`, 1)
  const gained = (await balanceOf(to)) - before
  end('DONE', `${what}, transaction ${hash}. The new wallet's balance rose by ${formatUnits(gained, 18)}`)
} catch (e) {
  // Only the error's class name is printed: its text could include request data.
  end('FAIL', `${what}: ${e?.constructor?.name ?? 'error'}. ${stateFile && existsSync(stateFile) ? 'This row now counts as used. Check the chain before doing anything else.' : 'Nothing was sent.'}`, 1)
}
