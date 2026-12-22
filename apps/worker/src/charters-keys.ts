/**
 * charters-keys: the only process that loads agent admin keys (03_DECISIONS S11). One pass, then exit; PM2 runs
 * it again a minute after exit. A pass with nothing to grant or revoke exits before any key is unlocked. It grants each armed charter its agent's Altana session (scoped to act() on that charter,
 * expiring with it, registered on KeyStore) and revokes sessions of charters that ended or expired, verifying both
 * on chain. The long-running worker only ever holds session keys, derived from the master.
 *
 *   CHARTERS_CHAINS=56,97   CHARTERS_ALTANA_KINDS=loan,grid,range   --dry-run
 *   CHARTERS_ACT_ONLY=none|0xabc…   required: the only Charters whose sessions this pass may grant or revoke
 *
 * Exit status is the outcome, not the process: 0 only when every grant and revoke it attempted is verified on chain
 * (or there was nothing to do); 2 when any grant or revoke failed or a chain could not be worked. The 11 Dec pass
 * exited 0 with all three grants failed (deferred finding 1), so a systemd PASS no longer hides a failed grant.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, fallback, http, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bsc, bscTestnet } from 'viem/chains'
import { closeDb } from '@marque/db'
import { loadKeystore } from '@marque/commerce'
import { V2, isCharterChain, type CharterKind, type ReferenceAgent } from '@marque/charters'
import { signerFromPrivateKey } from '@altananetwork/sdk'
import { altanaFor, networkOf, sessionsOnce } from './charters/sessions.js'
import { keysOnceV2, type AgentAdmin } from './charters/v2/keys.js'
import { anyKeyWork, pendingKeyWork } from './charters/pending.js'
import { passOutcome } from './charters/keys-outcome.js'
import { requireActAllowlist } from './charters/act-allowlist.js'
import { assertTestnetEndpoints, signingExecutors, signingFloor, testnetReceiptTransport } from './charters/signing-scope.js'

const DIR = process.env['CHARTERS_DIR'] ?? '/root/.marque/charters'
const CHAINS = (process.env['CHARTERS_CHAINS'] ?? '97').split(',').map(Number).filter(isCharterChain)
const DRY = process.argv.includes('--dry-run')
const ALTANA_KINDS = new Set((process.env['CHARTERS_ALTANA_KINDS'] ?? 'loan,grid,range').split(',').filter(Boolean) as CharterKind[])
const RPC: Record<56 | 97, string[]> = {
  56: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io'],
  97: ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545'],
}
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), worker: 'charters-keys', event, ...data }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
const readEnv = (name: string) => { try { return readFileSync(`${DIR}/charters.env`, 'utf8').match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1]?.trim() } catch { return undefined } }

async function main() {
  if (!CHAINS.length) throw new Error('CHARTERS_CHAINS names no supported chain')
  const only = requireActAllowlist('charters-keys grants and revokes sessions')
  log('keys_scope', { actOnly: [...only] })
  const floor = CHAINS.map((chainId) => signingFloor(chainId)).find((block) => block !== '0') ?? '0'
  const scopedTestnet = floor !== '0'
  const executors = signingExecutors(floor)
  const configured = (process.env['BSC_TESTNET_RPC'] ?? '').split(',').map((url) => url.trim()).filter(Boolean)
  const testnet = scopedTestnet ? [...configured, ...RPC[97]] : RPC[97]
  if (scopedTestnet) await assertTestnetEndpoints([...testnet, networkOf(97).publicRpcUrl])
  process.env['CHARTERS_DATABASE_URL'] ??= readEnv('CHARTERS_DATABASE_URL')
  const master = (process.env['CHARTERS_SESSION_MASTER'] ?? readEnv('CHARTERS_SESSION_MASTER')) as Hex | undefined
  if (!master) throw new Error('CHARTERS_SESSION_MASTER is not set')
  // Unlocking the four keystores is the costly part of a pass (scrypt, by design), and most minutes there is nothing
  // to grant or revoke. Read the pass's own queues first, without any key, and stop here when all are empty. The
  // If the queues cannot be read, stop before unlocking anything. The next scheduled pass can retry.
  const pending = await pendingKeyWork(CHAINS).catch(() => { throw new Error('Charter key queues could not be read') })
  if (!anyKeyWork(pending)) {
    try { writeFileSync(`${DIR}/keys-status.json`, JSON.stringify({ at: new Date().toISOString(), idle: true, pending }, null, 2)) } catch { /* best effort */ }
    await closeDb()
    // PM2 counts an exit inside its first second as a failed start and stops restarting after max_restarts of them.
    // An idle pass can be that quick, so it never exits before two seconds of uptime (asleep, not working).
    await new Promise((r) => setTimeout(r, Math.max(0, 2000 - process.uptime() * 1000)))
    return
  }
  log('keys_pending', { pending })
  const keelKey = loadKeystore(`${DIR}/keel-watcher`)
  const keel = { key: keelKey, address: privateKeyToAccount(keelKey).address, master }
  if (keel.address.toLowerCase() !== executors.keel.toLowerCase()) throw new Error('Keel watcher does not match the configured address')
  const admins = new Map<ReferenceAgent, AgentAdmin>([['keel', { agent: 'keel', key: keelKey, address: keel.address }]])
  for (const [agent, dir] of [['lattice', 'lattice-executor'], ['bound', 'bound-executor'], ['sluicegate', 'sluicegate-executor']] as const) {
    if (scopedTestnet && agent === 'sluicegate') continue
    const key = loadKeystore(`${DIR}/${dir}`)
    const address = privateKeyToAccount(key).address
    if (address.toLowerCase() !== executors[agent].toLowerCase()) throw new Error(`${agent} executor does not match the configured address`)
    admins.set(agent, { agent, key, address })
  }
  const status: Record<string, unknown> = { at: new Date().toISOString() }
  for (const c of CHAINS) {
    const transports = (c === 97 ? testnet : RPC[56]).map((url) => scopedTestnet ? testnetReceiptTransport(url) : http(url, { timeout: 20_000, retryCount: 1 }))
    const client = createPublicClient({ chain: c === 56 ? bsc : bscTestnet, transport: fallback(transports) }) as PublicClient
    try {
      const altanaKeel = await altanaFor([c], keel)
      const v1 = await sessionsOnce(client, altanaKeel, c, keel, { dryRun: DRY, log })
      let v2: unknown = null
      if (V2[c].fromBlock !== null) {
        // Each agent account is registered with the chain's relay once (counterfactual, no transaction) before its
        // first grant; grantSession and revokeSession then take the wallet and its signer per call.
        for (const [agent, a] of admins) {
          if (agent === 'keel') continue
          const wallet = await altanaKeel.createWallet({ signer: signerFromPrivateKey(a.key) })
          if (wallet.address.toLowerCase() !== a.address.toLowerCase()) throw new Error(`Altana wallet for ${agent} is not its executor address`)
        }
        v2 = await keysOnceV2({ client, altana: altanaKeel, chainId: c, master, admins, altanaKinds: ALTANA_KINDS, dryRun: DRY, log })
      }
      status[c] = { v1, v2 }
    } catch (e) {
      status[c] = { error: e instanceof Error ? e.message.slice(0, 300) : String(e) }
      log('keys_error', { chainId: c, error: status[c] })
    }
  }
  try { writeFileSync(`${DIR}/keys-status.json`, JSON.stringify(status, null, 2)) } catch { /* best effort */ }
  await closeDb()
  const outcome = passOutcome(status)
  log('keys_outcome', { ...outcome })
  if (!outcome.ok) process.exitCode = 2
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
