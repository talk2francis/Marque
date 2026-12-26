import { createPublicClient, type PublicClient } from 'viem'
import { bscTestnet } from 'viem/chains'
import { networkOf } from './sessions.js'
import { assertTestnetRelay, testnetReceiptTransport } from './signing-scope.js'
import { ALTANA_TESTNET_RELAY, collectProtocolProof, relayReader, twoHosts, type ProtocolProof } from './protocol-proof.js'

/**
 * What a protocol proof is read from (./protocol-proof.ts): two Testnet RPC endpoints on different hosts, each its own
 * client with no fallback (so they corroborate each other rather than standing in for each other), and the SDK's own
 * Testnet relay, checked to answer as chain 97 before it is asked anything; read methods only.
 */
export async function proofCollector(testnetUrls: readonly string[]): Promise<(wallet: string, charter: string) => Promise<ProtocolProof>> {
  if (networkOf(97).relayUrl !== ALTANA_TESTNET_RELAY) throw new Error('the SDK names another testnet relay')
  await assertTestnetRelay(ALTANA_TESTNET_RELAY)
  const [a, b] = twoHosts(testnetUrls).map((url) => createPublicClient({ chain: bscTestnet, transport: testnetReceiptTransport(url) }) as PublicClient)
  const relay = relayReader(ALTANA_TESTNET_RELAY)
  return (wallet, charter) => collectProtocolProof(wallet, charter, { readers: [a!, b!], relay, keyStore: networkOf(97).keyStore })
}
