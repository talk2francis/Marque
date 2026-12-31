/**
 * charters-revoke: revoke ONE v2 Charter's agent session early, on chain 97, and verify it on KeyStore. One run, then
 * exit. It does not end the Charter, does not act, and does not touch any other key (charters/revoke-one.ts).
 *
 *   CHARTERS_ACT_ONLY=<the Charter>  required, and must name exactly the Charter given below
 *   node --import tsx src/charters-revoke.ts --charter 0x7D18…Ed57 [--dry-run]
 *
 * Exit: 0 revoked by this run and verified on KeyStore; 3 KeyStore already showed the key invalid (nothing sent);
 * 6 an ambiguous grant whose key KeyStore shows invalid now: not proof, nothing sent, the row keeps its status;
 * 5 a dry run that found a valid key it would revoke; 2 sent but KeyStore still shows the key; 4 refused before
 * anything was unlocked (or another operator procedure holds the operator lock); 1 any other error. A real run holds
 * the operator lock (charters/operator-lock.ts) from before it reads the row to its last write; SIGTERM before the
 * revocation is sent, a lost lock, or a row that changed meanwhile exits 2 with nothing overwritten.
 */
import { readFileSync } from 'node:fs'
import { createPublicClient, fallback, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bscTestnet } from 'viem/chains'
import { closeDb } from '@marque/db'
import { loadKeystore } from '@marque/commerce'
import { requireActAllowlist } from './charters/act-allowlist.js'
import { altanaFor, networkOf } from './charters/sessions.js'
import { installRelayGuard } from './charters/relay-guard.js'
import { revokeOne } from './charters/revoke-one.js'
import { acquireOperatorLock, holdInterrupted, stopOnSignals } from './charters/operator-lock.js'
import { assertTestnetEndpoints, keyDirFor, signingExecutors, signingFloor, testnetReceiptTransport } from './charters/signing-scope.js'

const DIR = process.env['CHARTERS_DIR'] ?? '/root/.marque/charters'
const DRY = process.argv.includes('--dry-run')
const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined }
const RPC97 = ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545']
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), worker: 'charters-revoke', event, ...data }))
const readEnv = (name: string) => { try { return readFileSync(`${DIR}/charters.env`, 'utf8').match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1]?.trim() } catch { return undefined } }

async function main() {
  const charter = arg('--charter') ?? ''
  if ((process.env['CHARTERS_CHAINS'] ?? '97') !== '97') throw new Error('charters-revoke runs on chain 97 only')
  const only = requireActAllowlist('charters-revoke revokes a session')
  const floor = signingFloor(97)
  const executors = signingExecutors(floor)
  const configured = (process.env['BSC_TESTNET_RPC'] ?? '').split(',').map((u) => u.trim()).filter(Boolean)
  const urls = [...configured, ...RPC97]
  await assertTestnetEndpoints([...urls, networkOf(97).publicRpcUrl])
  const client = createPublicClient({ chain: bscTestnet, transport: fallback(urls.map((u) => testnetReceiptTransport(u))) }) as PublicClient
  // A dry run is secret-free: database credential from its own environment, charters.env never opened, no master.
  let master: Hex | undefined
  if (DRY) {
    if (!process.env['CHARTERS_DATABASE_URL']?.trim()) throw new Error('--dry-run needs CHARTERS_DATABASE_URL in its environment (charters.env is never opened)')
    if (process.env['CHARTERS_SESSION_MASTER'] !== undefined) throw new Error('--dry-run refuses a session master in its environment')
  } else {
    process.env['CHARTERS_DATABASE_URL'] ??= readEnv('CHARTERS_DATABASE_URL')
    master = (process.env['CHARTERS_SESSION_MASTER'] ?? readEnv('CHARTERS_SESSION_MASTER')) as Hex | undefined
    if (!master) throw new Error('CHARTERS_SESSION_MASTER is not set')
    // Every relay answer the admin key would sign is checked first (charters/relay-guard.ts): only this one revocation.
    if (floor !== '0') installRelayGuard({ relayUrl: networkOf(97).relayUrl ?? '', nonceOf: (wallet) => client.getTransactionCount({ address: wallet }), onReport: (r) => log('relay_guard', { method: r.method, step: r.step, ok: r.ok, problems: r.problems }) })
  }
  // A real run holds the operator lock from before it reads the row to its last write, so it can never overlap a
  // grant pass, a reconciliation record or another revocation. Busy: nothing is read or sent (exit 4).
  const lock = DRY ? null : await acquireOperatorLock('charters-revoke', { log })
  if (!DRY && !lock) {
    await closeDb()
    log('revoke_one_outcome', { outcome: 'refused', reason: 'another operator procedure holds the operator lock: nothing was done', dryRun: false })
    process.exitCode = 4
    return
  }
  const unhook = lock ? stopOnSignals(lock) : () => undefined
  if (lock) {
    // Under the lock a 'granting' row of this Charter is an interrupted grant: held first, exactly as a key pass does.
    const interrupted = await holdInterrupted(lock, [97], only)
    if (interrupted.held.length) log('revoke_one_interrupted_held', { charters: interrupted.held })
  }
  let loaded = 0
  const r = await revokeOne(charter, only, {
    client, master, executors, log, dryRun: DRY, ...(lock ? { lock } : {}),
    loadAdmin: (agent) => {
      if (++loaded > 1) throw new Error('only one admin key may be unlocked')
      const key = loadKeystore(`${DIR}/${keyDirFor(floor, agent)}`)
      log('revoke_one_loaded', { agent })
      return { key, address: privateKeyToAccount(key).address as Address }
    },
    altana: () => { if (!master) throw new Error('no relay client in a dry run'); return altanaFor([97], { address: executors.keel as Address, master }) },
  })
  unhook()
  const lost = lock?.lost() ?? false
  await lock?.release()
  await closeDb()
  log('revoke_one_outcome', { ...r, dryRun: DRY, ...(lost ? { operatorLock: 'lost during the run' } : {}) })
  process.exitCode = lost ? 2 : { revoked: 0, still_valid: 2, already_invalid: 3, refused: 4, would_revoke: 5, held_unresolved: 6, stopped: 2, row_changed: 2 }[r.outcome]
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
