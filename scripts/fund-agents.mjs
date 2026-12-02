/**
 * Fund the five reference-agent wallets with a little tBNB so each can
 * broadcast its own ERC-8004 registration.
 *
 * TESTNET ONLY. AGENTS.md gate 1 covers mainnet state changes; testnet is free.
 * The agent is the sole key-holder for its own wallet, so registration must be
 * signed by the agent's key, not the project wallet — hence a transfer rather
 * than registering on their behalf.
 */
import { createWalletClient, createPublicClient, http, parseEther, formatEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bscTestnet } from 'viem/chains'

const AGENTS = {
  bound: '0x9836825c48713Acc7fC27E2E1674e96ea56F7e4F',
  keel: '0x8BBBcAEB2DB5CC7483541BcF49b44c0ce9b10Cbb',
  lattice: '0xA6E73F468CdA31f95f7Ca33068AB39D5B6A73656',
  redcell: '0x9848D619D26ec15Ee3d553D30aaaE2dF31ba9e0c',
  sluicegate: '0x2BC3621625387385804A674AFF9794E3151115ab',
}
const PER_AGENT = parseEther('0.01')

const pk = process.env.MARQUE_TESTNET_PK
if (!pk) throw new Error('MARQUE_TESTNET_PK not in env')
const account = privateKeyToAccount(pk.startsWith('0x') ? pk : `0x${pk}`)
const RPC = (process.env.BSC_TESTNET_RPC ?? 'https://data-seed-prebsc-1-s1.bnbchain.org:8545').split(',')[0].trim()
const transport = http(RPC)
const pub = createPublicClient({ chain: bscTestnet, transport })
const wallet = createWalletClient({ account, chain: bscTestnet, transport })

console.log(`funder ${account.address}  balance ${formatEther(await pub.getBalance({ address: account.address }))} tBNB`)

for (const [name, to] of Object.entries(AGENTS)) {
  const have = await pub.getBalance({ address: to })
  if (have >= PER_AGENT) { console.log(`${name.padEnd(11)} already holds ${formatEther(have)} tBNB — skipped`); continue }
  const hash = await wallet.sendTransaction({ to, value: PER_AGENT })
  const rcpt = await pub.waitForTransactionReceipt({ hash })
  console.log(`${name.padEnd(11)} ${formatEther(PER_AGENT)} tBNB  ${rcpt.status}  ${hash}`)
}
console.log(`funder left  ${formatEther(await pub.getBalance({ address: account.address }))} tBNB`)
