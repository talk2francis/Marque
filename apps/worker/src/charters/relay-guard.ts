import {
  decodeAbiParameters, decodeFunctionData, encodeAbiParameters, getAddress, hashTypedData, isAddress, isHex, keccak256, padHex, parseAbi,
  parseAbiParameters, toHex, toRlp, concatHex, type Address, type Hex,
} from 'viem'
import { publicKeyToAddress } from 'viem/accounts'

/**
 * The relay answer guard (orchestrator, 31 Dec 2026, item 3: "do not reintroduce the same unresolved authorization
 * risk"). The Altana SDK 1.2.0 signs, with porto 0.2.37, the digests the relay builds: `prepareCalls` and
 * `prepareUpgradeAccount` return a digest and the SDK signs it without checking what it commits to (porto checks only
 * when a merchant URL is set, and the SDK sets none). This guard sits between the SDK and the relay, on chain 97 only.
 * For every answer that carries a digest to be signed it:
 *   1. recomputes the digest itself, from the answer's own fields, with the EIP-712 types and domains pinned below
 *      (read from the chain 97 contracts on 31 Dec: the Orchestrator's INTENT_TYPEHASH and SIGNED_CALL_TYPEHASH match
 *      these type strings exactly), and refuses when the relay's digest differs;
 *   2. decodes every call the digest commits to and refuses anything that is not exactly the step the worker is
 *      taking (the expectation it set before calling the SDK): for a wallet set-up, only the delegation to the pinned
 *      account proxy, bound to chain 97, and the authorization of the wallet's own admin key; for a grant, only the
 *      named session key, scoped to act() on the one Charter, expiring with it, its fee-spend limits, and its KeyStore
 *      registration; for a revocation, only the revocation of that one key;
 *   3. checks the intent around the calls: this wallet, chain 97 (never a multichain nonce), a short expiry, fees
 *      paid by the wallet in tBNB under a cap, no funder, settler or fund transfer, the pinned account implementation;
 *   4. remembers what it accepted and lets the matching submission (wallet_sendPreparedCalls, wallet_upgradeAccount)
 *      through only when its context is the accepted one, so the relay cannot swap the payload between prepare and
 *      send. Every other relay method that could change state is refused.
 * A refusal answers the SDK with a JSON-RPC error, so nothing is signed. In "inspect" mode (the relay check before
 * any grant, CHARTERS_KEYS_EXPECT=relay-check) every prepare answer is checked and reported, and every one is refused
 * afterwards, so the check signs and submits nothing.
 *
 * What it does not remove (stated, not hidden): it trusts the chain 97 contracts at the pinned addresses (their code
 * is what was read on 31 Dec), and a refusal cannot stop the relay from doing anything it could already do without
 * our signature.
 */

export const ALTANA_97 = {
  chainId: 97,
  /** The account proxy every wallet delegates to (EIP-7702). */
  proxy: '0x4f4dde38da9f8abbb96c48ca520b992d4badc3d6',
  /** The IthacaAccount 0.5.10 implementation the proxy points at. */
  accountImplementation: '0x33ad2f49ab9f122f5f0fdf579f575724eff353de',
  orchestrator: '0xcb5cef3c54aa90e9a7ad602a258d3d360cc862b9',
  orchestratorDomain: { name: 'Orchestrator', version: '0.5.5' },
  keyStore: '0x6b8361c29d05d498b1a12b54a37310f94171e94a',
  keyStoreController: '0xb530d1971f5453f3359518343f05d0aedfff7e12',
  /** Read on chain 31 Dec 2026: Orchestrator INTENT_TYPEHASH, SIGNED_CALL_TYPEHASH, CALL_TYPEHASH. */
  intentTypehash: '0x32ea001e8ffe499807c3f32d34d7e040163b7744091bec80a98c54abd3841386',
  signedCallTypehash: '0xb3ab12b09e311d9da599763c22609320b6f3d062ecd1b9454761710f8db60cb7',
  callTypehash: '0x9085b19ea56248c94d86174b3784cfaaa8673d1041d6441f61ff52752dac8483',
} as const

export const INTENT_TYPES = {
  Call: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }],
  Intent: [
    { name: 'multichain', type: 'bool' }, { name: 'eoa', type: 'address' }, { name: 'calls', type: 'Call[]' }, { name: 'nonce', type: 'uint256' },
    { name: 'payer', type: 'address' }, { name: 'paymentToken', type: 'address' }, { name: 'paymentMaxAmount', type: 'uint256' },
    { name: 'combinedGas', type: 'uint256' }, { name: 'encodedPreCalls', type: 'bytes[]' }, { name: 'encodedFundTransfers', type: 'bytes[]' },
    { name: 'settler', type: 'address' }, { name: 'expiry', type: 'uint256' },
  ],
} as const
export const SIGNED_CALL_TYPES = {
  Call: INTENT_TYPES.Call,
  SignedCall: [{ name: 'multichain', type: 'bool' }, { name: 'eoa', type: 'address' }, { name: 'calls', type: 'Call[]' }, { name: 'nonce', type: 'uint256' }],
} as const

/** porto: a nonce whose top 16 bits are 0xc1d0 is multichain, and its digest drops the chain id. */
export const MULTICHAIN_PREFIX = 0xc1d0n
export const ACT_SELECTOR = '0xee42b10b' // act()
export const ANY_SELECTOR = '0x32323232'
const ZERO = '0x0000000000000000000000000000000000000000'
/** The SDK's KeyStore fee margin is 10% over an oracle-driven fee (about 0.00105 tBNB on 31 Dec); 0.002 covers it. */
export const KEYSTORE_FEE_MAX = 2_000_000_000_000_000n
export const RELAY_FEE_MAX = 3_000_000_000_000_000n // 0.003 tBNB for the relay's own fee, per intent
const INTENT_EXPIRY_MAX_S = 30 * 60

const accountAbi = parseAbi([
  'function authorize((uint40 expiry, uint8 keyType, bool isSuperAdmin, bytes publicKey) key)',
  'function revoke(bytes32 keyHash)',
  'function setCanExecute(bytes32 keyHash, address target, bytes4 fnSel, bool can)',
  'function setSpendLimit(bytes32 keyHash, address token, uint8 period, uint256 limit)',
  'function setCallChecker(bytes32 keyHash, address target, address checker)',
  'function removeSpendLimit(bytes32 keyHash, address token, uint8 period)',
  'function setSignatureCheckerApproval(bytes32 keyHash, address checker, bool isApproved)',
  'function upgradeProxyAccount(address newImplementation)',
  'function setLabel(string label)',
  'function invalidateNonce(uint256 nonce)',
])
const controllerAbi = parseAbi([
  'function initialRegisterKey(bytes32 keyId, address validator, bytes metadata, bytes publicKey, uint40 expiry) payable',
  'function registerKey(bytes32 keyId, address validator, bytes metadata, bytes publicKey, uint40 expiry) payable',
])
const keyStoreAbi = parseAbi(['function revokeKey(address user, bytes32 keyId)'])
const CALLS = parseAbiParameters('(address to, uint256 value, bytes data)[]')
const SIGNED_CALL = parseAbiParameters('(address eoa, bytes executionData, uint256 nonce, bytes signature)')

export interface Call { to: Address; value: bigint; data: Hex }
export type Expectation =
  | { step: 'wallet'; wallet: Address; adminKeys: readonly Hex[]; walletNonce: number }
  | { step: 'grant'; wallet: Address; adminKeys: readonly Hex[]; sessionKeys: readonly Hex[]; charter: Address; expiry: number; feeSpendMax: bigint }
  | { step: 'revoke'; wallet: Address; adminKeys: readonly Hex[]; sessionKeys: readonly Hex[] }

const lower = (a: string) => a.toLowerCase()
const same = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase()
const big = (v: unknown): bigint | null => { try { return typeof v === 'bigint' ? v : typeof v === 'number' && Number.isSafeInteger(v) ? BigInt(v) : typeof v === 'string' && /^(0x[0-9a-fA-F]+|\d+)$/.test(v) ? BigInt(v) : null } catch { return null } }
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
export const isMultichainNonce = (n: bigint) => n >> 240n === MULTICHAIN_PREFIX

/** The account's key hash, as porto and IthacaAccount compute it: keccak256(abi.encode(uint8 type, keccak256(publicKey))). */
export function keyHash(keyType: number, publicKey: Hex): Hex {
  const pk = (publicKey.length - 2) / 2 < 32 ? padHex(publicKey, { size: 32 }) : publicKey
  return keccak256(encodeAbiParameters(parseAbiParameters('uint8, bytes32'), [keyType, keccak256(pk)]))
}
/** The two encodings a secp256k1 key can take: the 65-byte public key the SDK registers, and the padded address porto uses. */
export function keyForms(publicKey65: Hex, address: Address): Hex[] {
  return [lower(publicKey65) as Hex, lower(padHex(address, { size: 32 })) as Hex]
}

/** EIP-7702 authorization digest: keccak256(0x05 || rlp([chainId, address, nonce])). */
export function authorizationDigest(a: { chainId: number; address: Address; nonce: number }): Hex {
  const n = (x: number | bigint) => (BigInt(x) === 0n ? '0x' : toHex(BigInt(x)))
  return keccak256(concatHex(['0x05', toRlp([n(a.chainId), a.address, n(a.nonce)])]))
}

function orchestratorDomain(multichain: boolean) {
  const d = { name: ALTANA_97.orchestratorDomain.name, version: ALTANA_97.orchestratorDomain.version, verifyingContract: getAddress(ALTANA_97.orchestrator) }
  return multichain ? d : { ...d, chainId: ALTANA_97.chainId }
}

export function decodeCalls(executionData: Hex): Call[] {
  const [calls] = decodeAbiParameters(CALLS, executionData)
  const out = calls.map((c) => ({ to: getAddress(c.to), value: c.value, data: c.data }))
  // Strict: only the canonical encoding, so the decoded calls are exactly what the bytes commit to.
  if (lower(encodeAbiParameters(CALLS, [out])) !== lower(executionData)) throw new Error('the calls are not canonically encoded')
  return out
}

/** The calls a wallet may sign in one step, or the reasons it may not. */
export function checkCalls(calls: Call[], x: Expectation, where: 'intent' | 'preCall'): string[] {
  const bad: string[] = []
  const self = (c: Call) => same(c.to, ZERO) || same(c.to, x.wallet)
  const adminHashes = x.adminKeys.map((k) => lower(keyHash(2, k)))
  const sessionKeys = 'sessionKeys' in x ? x.sessionKeys.map(lower) : []
  const sessionHashes = sessionKeys.map((k) => lower(keyHash(2, k as Hex)))
  let authorizedSession = 0, canAct = 0, registered = 0, revoked = 0
  for (const [i, c] of calls.entries()) {
    const at = `${where} call ${i + 1}`
    if (self(c)) {
      if (c.value !== 0n) { bad.push(`${at}: a call to the wallet itself carries value`); continue }
      let f: ReturnType<typeof decodeFunctionData<typeof accountAbi>>
      try { f = decodeFunctionData({ abi: accountAbi, data: c.data }) } catch { bad.push(`${at}: an unknown call to the wallet itself (${c.data.slice(0, 10)})`); continue }
      if (f.functionName === 'authorize') {
        const k = f.args[0]
        const pk = lower(k.publicKey)
        if (x.step === 'wallet' || where === 'preCall') {
          if (!(k.keyType === 2 && k.isSuperAdmin && k.expiry === 0 && x.adminKeys.map(lower).includes(pk))) bad.push(`${at}: authorizes a key that is not this wallet's own admin key`)
        } else if (x.step === 'grant') {
          if (!(k.keyType === 2 && !k.isSuperAdmin && Number(k.expiry) === x.expiry && sessionKeys.includes(pk))) bad.push(`${at}: authorizes a key that is not the session key for this Charter (or not with its expiry, or as an admin)`)
          else authorizedSession += 1
        } else bad.push(`${at}: authorizes a key during a revocation`)
      } else if (f.functionName === 'setCanExecute') {
        const [h, target, sel, can] = f.args
        if (x.step !== 'grant' || where === 'preCall' || !sessionHashes.includes(lower(h)) || !can) { bad.push(`${at}: sets a permission outside the grant's session key`); continue }
        if (same(target, (x as { charter: Address }).charter) && same(sel, ACT_SELECTOR)) canAct += 1
        else if (!(same(target, ALTANA_97.orchestrator) && same(sel, ANY_SELECTOR))) bad.push(`${at}: lets the session call ${short(target)} ${sel}, not act() on the Charter`)
      } else if (f.functionName === 'setSpendLimit') {
        const [h, , period, limit] = f.args
        if (x.step !== 'grant' || where === 'preCall' || !sessionHashes.includes(lower(h))) bad.push(`${at}: a spend limit outside the grant's session key`)
        else if (limit > x.feeSpendMax || period > 5) bad.push(`${at}: a spend limit above the fee cap`)
      } else if (f.functionName === 'revoke') {
        if (x.step !== 'revoke' || !sessionHashes.includes(lower(f.args[0]))) bad.push(`${at}: revokes a key other than the session being revoked`)
        else if (adminHashes.includes(lower(f.args[0]))) bad.push(`${at}: revokes the admin key`)
        else revoked += 1
      } else bad.push(`${at}: ${f.functionName} on the wallet itself is never part of this step`)
      continue
    }
    if (same(c.to, ALTANA_97.keyStoreController)) {
      let f: ReturnType<typeof decodeFunctionData<typeof controllerAbi>>
      try { f = decodeFunctionData({ abi: controllerAbi, data: c.data }) } catch { bad.push(`${at}: an unknown KeyStore controller call`); continue }
      const [keyId, validator, metadata, pk, expiry] = f.args
      if (c.value > KEYSTORE_FEE_MAX) bad.push(`${at}: KeyStore fee ${c.value} above the cap`)
      if (!same(validator, ZERO) || metadata !== '0x' || lower(keccak256(pk)) !== lower(keyId)) { bad.push(`${at}: a KeyStore registration with a validator, metadata or a key id that is not its key`); continue }
      if (f.functionName === 'initialRegisterKey') {
        if (!(x.adminKeys.map(lower).includes(lower(pk)) && expiry === 0)) bad.push(`${at}: registers a root key that is not this wallet's admin key`)
      } else if (x.step === 'grant' && sessionKeys.includes(lower(pk)) && Number(expiry) === x.expiry && where === 'intent') registered += 1
      else bad.push(`${at}: registers a key that is not the session key for this Charter (or not with its expiry)`)
      continue
    }
    if (same(c.to, ALTANA_97.keyStore)) {
      try {
        const f = decodeFunctionData({ abi: keyStoreAbi, data: c.data })
        const [user, keyId] = f.args
        if (x.step !== 'revoke' || !same(user, x.wallet) || !sessionKeys.map((k) => lower(keccak256(k as Hex))).includes(lower(keyId)) || c.value !== 0n) bad.push(`${at}: a KeyStore revocation outside this step`)
      } catch { bad.push(`${at}: an unknown KeyStore call`) }
      continue
    }
    bad.push(`${at}: a call to ${short(c.to)}, which is neither the wallet nor KeyStore`)
  }
  if (x.step === 'grant' && where === 'intent') {
    if (authorizedSession !== 1) bad.push(`the grant authorizes the session key ${authorizedSession} times, not once`)
    if (canAct !== 1) bad.push(`the grant allows act() on the Charter ${canAct} times, not once`)
    if (registered !== 1) bad.push(`the grant registers the session key in KeyStore ${registered} times, not once`)
  }
  if (x.step === 'revoke' && where === 'intent' && revoked !== 1) bad.push(`the revocation revokes the key ${revoked} times, not once`)
  return bad
}

/** A preCall (SignedCall) carried inside an intent or prepared for a wallet set-up: only the wallet's own admin key. */
export function checkPreCall(p: { eoa: Address; executionData: Hex; nonce: bigint }, x: Expectation): string[] {
  const bad: string[] = []
  if (!same(p.eoa, ZERO) && !same(p.eoa, x.wallet)) bad.push(`a preCall for another account ${short(p.eoa)}`)
  let calls: Call[] = []
  try { calls = decodeCalls(p.executionData) } catch (e) { return [...bad, `a preCall whose calls cannot be decoded (${(e as Error).message})`] }
  if (calls.length === 0) bad.push('an empty preCall')
  return [...bad, ...checkCalls(calls, x, 'preCall')]
}

interface IntentMessage {
  multichain: boolean; eoa: Address; calls: Call[]; nonce: bigint; payer: Address; paymentToken: Address; paymentMaxAmount: bigint
  combinedGas: bigint; encodedPreCalls: Hex[]; encodedFundTransfers: Hex[]; settler: Address; expiry: bigint
}

/** wallet_prepareCalls: the digest is recomputed from the intent itself and every part of the intent is checked. */
export function checkPreparedCalls(answer: unknown, x: Expectation, nowS: number): { bad: string[]; digest: Hex | null; intent: Record<string, unknown> | null } {
  const bad: string[] = []
  const a = answer as { digest?: unknown; context?: { quote?: { chainId?: unknown; orchestrator?: unknown; intent?: Record<string, unknown> }; preCall?: unknown } }
  const q = a?.context?.quote
  const it = q?.intent
  if (!it || !isHex(a?.digest)) return { bad: ['the relay answer has no intent or digest'], digest: null, intent: null }
  if (a.context?.preCall) bad.push('the answer is itself a preCall: a grant or revocation is never signed as a preCall')
  if (big(q?.chainId) !== 97n) bad.push(`the quote is for chain ${String(q?.chainId)}, not 97`)
  if (!same(q?.orchestrator, ALTANA_97.orchestrator)) bad.push('the quote names another orchestrator')
  let calls: Call[] = []
  try { calls = decodeCalls(it['executionData'] as Hex) } catch (e) { bad.push(`the intent's calls cannot be decoded (${(e as Error).message})`) }
  const nonce = big(it['nonce']), expiry = big(it['expiry']), combinedGas = big(it['combinedGas']), paymentMax = big(it['paymentMaxAmount'] ?? it['totalPaymentMaxAmount'])
  const pre = Array.isArray(it['encodedPreCalls']) ? it['encodedPreCalls'] as Hex[] : null
  const fund = Array.isArray(it['encodedFundTransfers']) ? it['encodedFundTransfers'] as Hex[] : null
  if (nonce === null || expiry === null || combinedGas === null || paymentMax === null || !pre || !fund) return { bad: [...bad, 'the intent is missing a field'], digest: null, intent: null }
  if (!same(it['eoa'], x.wallet)) bad.push(`the intent is for another account ${short(String(it['eoa']))}`)
  if (isMultichainNonce(nonce) || it['isMultichain'] === true) bad.push('the intent uses a multichain nonce: it would be valid on every chain')
  if (expiry <= BigInt(nowS) || expiry > BigInt(nowS + INTENT_EXPIRY_MAX_S)) bad.push(`the intent expires ${expiry}, not within 30 minutes of now`)
  if (!same(it['payer'], ZERO) && !same(it['payer'], x.wallet)) bad.push('another account pays for the intent')
  if (!same(it['paymentToken'], ZERO)) bad.push('the intent pays its fee in a token, not tBNB')
  if (paymentMax > RELAY_FEE_MAX) bad.push(`the intent's fee ceiling ${paymentMax} is above the cap`)
  if (fund.length) bad.push('the intent carries fund transfers')
  if (!same(it['settler'] ?? ZERO, ZERO) || ((it['settlerContext'] ?? '0x') !== '0x')) bad.push('the intent names a settler')
  if (!same(it['funder'] ?? ZERO, ZERO) || ((it['funderSignature'] ?? '0x') !== '0x')) bad.push('the intent names a funder')
  const impl = it['supportedAccountImplementation']
  if (impl !== undefined && !same(impl, ZERO) && !same(impl, ALTANA_97.accountImplementation)) bad.push('the intent names another account implementation')
  for (const [i, e] of pre.entries()) {
    try {
      const [p] = decodeAbiParameters(SIGNED_CALL, e)
      bad.push(...checkPreCall({ eoa: getAddress(p.eoa), executionData: p.executionData, nonce: p.nonce }, x).map((b) => `preCall ${i + 1}: ${b}`))
    } catch { bad.push(`preCall ${i + 1} cannot be decoded`) }
  }
  bad.push(...checkCalls(calls, x, 'intent'))
  const message: IntentMessage = {
    multichain: isMultichainNonce(nonce), eoa: getAddress(String(it['eoa'])), calls, nonce, payer: getAddress(String(it['payer'])),
    paymentToken: getAddress(String(it['paymentToken'])), paymentMaxAmount: paymentMax, combinedGas, encodedPreCalls: pre, encodedFundTransfers: fund,
    settler: getAddress(String(it['settler'] ?? ZERO)), expiry,
  }
  const digest = hashTypedData({ domain: orchestratorDomain(message.multichain), types: INTENT_TYPES, primaryType: 'Intent', message })
  if (lower(digest) !== lower(a.digest as string)) bad.push('the relay digest is not the digest of this intent')
  return { bad, digest, intent: it }
}

/** wallet_prepareUpgradeAccount: the delegation and the set-up preCall, each digest recomputed. */
export function checkPreparedUpgrade(answer: unknown, x: Expectation): { bad: string[]; digests: Hex[] } {
  const bad: string[] = []
  if (x.step !== 'wallet') return { bad: ['a wallet set-up was prepared during another step'], digests: [] }
  const a = answer as { chainId?: unknown; context?: { address?: unknown; chainId?: unknown; authorization?: { address?: unknown; chainId?: unknown; nonce?: unknown }; preCall?: { eoa?: unknown; executionData?: unknown; nonce?: unknown } }; digests?: Record<string, unknown> }
  const c = a?.context, auth = c?.authorization, pc = c?.preCall
  const names = Object.keys(a?.digests ?? {}).sort().join(',')
  if (names !== 'auth,exec') bad.push(`the answer asks to sign ${names || 'nothing'}, not exactly the delegation and the set-up call`)
  if (!c || !auth || !pc) return { bad: [...bad, 'the answer has no authorization or preCall'], digests: [] }
  if (!same(c.address, x.wallet)) bad.push('the set-up is for another account')
  if (big(c.chainId) !== 97n || big(a.chainId) !== 97n) bad.push('the set-up is not for chain 97')
  const authChain = Number(big(auth.chainId) ?? -1), authNonce = Number(big(auth.nonce) ?? -1)
  if (!same(auth.address, ALTANA_97.proxy)) bad.push(`the delegation is to ${short(String(auth.address))}, not the pinned account proxy`)
  if (authChain !== 97) bad.push(`the delegation is bound to chain id ${authChain}, not 97${authChain === 0 ? ' (0 is valid on every chain)' : ''}`)
  if (authNonce !== x.walletNonce) bad.push(`the delegation uses nonce ${authNonce}, not the wallet's ${x.walletNonce}`)
  const want: Hex[] = []
  if (isAddress(String(auth.address)) && authChain >= 0 && authNonce >= 0) {
    const d = authorizationDigest({ chainId: authChain, address: getAddress(String(auth.address)), nonce: authNonce })
    want.push(d)
    if (!same(a.digests?.['auth'], d)) bad.push('the relay delegation digest is not the digest of this delegation')
  }
  const pNonce = big(pc.nonce)
  if (!isAddress(String(pc.eoa)) || !isHex(pc.executionData) || pNonce === null) bad.push('the set-up preCall is malformed')
  else {
    bad.push(...checkPreCall({ eoa: getAddress(String(pc.eoa)), executionData: pc.executionData, nonce: pNonce }, x))
    let calls: Call[] = []
    try { calls = decodeCalls(pc.executionData) } catch { /* reported above */ }
    const multichain = isMultichainNonce(pNonce)
    const msg = { multichain, eoa: getAddress(String(pc.eoa)), calls, nonce: pNonce }
    const d = hashTypedData({ domain: orchestratorDomain(multichain), types: SIGNED_CALL_TYPES, primaryType: 'SignedCall', message: msg })
    want.push(d)
    if (!same(a.digests?.['exec'], d)) bad.push('the relay set-up digest is not the digest of this preCall')
  }
  return { bad, digests: want }
}

export type GuardMode = 'enforce' | 'inspect'
export interface GuardReport { method: string; step: string; ok: boolean; problems: string[] }
/** Methods that only read; anything else that is not checked below is refused. */
const READ_METHODS = new Set(['wallet_getCapabilities', 'wallet_getCallsStatus', 'wallet_getCallsHistory', 'wallet_getKeys', 'wallet_getAuthorization', 'wallet_feeTokens', 'health', 'eth_chainId'])

/**
 * The guard as a fetch wrapper: only requests to the relay URL are looked at; every other request passes unchanged.
 * `expect()` names the step before the SDK call; `clear()` after it. Nothing reaches the relay's submission methods
 * unless its context is one this guard accepted in the same step.
 */
export function relayGuard(opts: { relayUrl: string; mode: GuardMode; now?: () => number; base?: typeof fetch; onReport?: (r: GuardReport) => void; inspectSteps?: ReadonlySet<Expectation['step']> }) {
  const base = opts.base ?? globalThis.fetch.bind(globalThis)
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000))
  const target = new URL(opts.relayUrl)
  let expectation: Expectation | null = null
  const accepted = new Set<string>()
  const reports: GuardReport[] = []
  const inspecting = () => opts.mode === 'inspect' || (expectation !== null && (opts.inspectSteps?.has(expectation.step) ?? false))
  const report = (r: GuardReport) => { reports.push(r); opts.onReport?.(r) }
  const refuse = (id: unknown, why: string) => new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code: -32099, message: `Marque relay guard refused: ${why}` } }), { status: 200, headers: { 'content-type': 'application/json' } })
  /** The digests an answer (or a submitted context) commits to, recomputed; null when they cannot be computed. */
  const digestsOf = (method: string, answer: unknown, x: Expectation, t: number): string | null => {
    if (method === 'wallet_prepareCalls') { const r = checkPreparedCalls(answer, x, t); return r.digest ? lower(r.digest) : null }
    const r = checkPreparedUpgrade(answer, x)
    return r.digests.length === 2 ? r.digests.map(lower).join(',') : null
  }

  const wrapped = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.origin !== target.origin || url.pathname !== target.pathname) return base(input, init)
    let body: { id?: unknown; method?: string; params?: unknown[] } | Array<unknown>
    try { body = JSON.parse(String(init?.body ?? '')) } catch { return refuse(null, 'a relay request that is not JSON') }
    if (Array.isArray(body)) return refuse(null, 'batched relay requests are not used')
    const method = String(body.method ?? '')
    if (READ_METHODS.has(method)) return base(input, init)
    const step = expectation?.step ?? 'none'
    if (method === 'wallet_prepareCalls' || method === 'wallet_prepareUpgradeAccount') {
      if (!expectation) { report({ method, step, ok: false, problems: ['no step was expected'] }); return refuse(body.id, 'no step was expected') }
      const res = await base(input, init)
      const text = await res.text()
      let parsed: { result?: unknown; error?: unknown }
      try { parsed = JSON.parse(text) } catch { return refuse(body.id, 'the relay answer is not JSON') }
      if (parsed.error || !parsed.result) { report({ method, step, ok: false, problems: ['the relay answered with an error'] }); return new Response(text, { status: res.status, headers: { 'content-type': 'application/json' } }) }
      const checked = method === 'wallet_prepareCalls' ? checkPreparedCalls(parsed.result, expectation, now()).bad : checkPreparedUpgrade(parsed.result, expectation).bad
      report({ method, step, ok: checked.length === 0, problems: checked })
      if (checked.length) return refuse(body.id, checked.slice(0, 3).join('; '))
      if (inspecting()) return refuse(body.id, 'relay check only: the answer passed and nothing is signed')
      const d = digestsOf(method, parsed.result, expectation, now())
      if (!d) return refuse(body.id, 'the digests of the answer could not be computed')
      accepted.add(d)
      return new Response(text, { status: res.status, headers: { 'content-type': 'application/json' } })
    }
    if (method === 'wallet_sendPreparedCalls' || method === 'wallet_upgradeAccount') {
      // What is submitted must be what was accepted: its digests are recomputed from the submitted context itself
      // (format-independent), and must be exactly the digests accepted in this step.
      const ctx = (body.params?.[0] as { context?: unknown } | undefined)?.context
      const sent = expectation ? digestsOf(method === 'wallet_upgradeAccount' ? 'wallet_prepareUpgradeAccount' : 'wallet_prepareCalls', method === 'wallet_upgradeAccount' ? { chainId: (ctx as { chainId?: unknown } | undefined)?.chainId, context: ctx, digests: { auth: '0x', exec: '0x' } } : { digest: '0x', context: ctx }, expectation, now()) : null
      if (inspecting() || !expectation || sent === null || !accepted.has(sent)) {
        report({ method, step, ok: false, problems: ['a submission that is not the payload this guard accepted'] })
        return refuse(body.id, 'a submission that is not the accepted payload')
      }
      accepted.delete(sent)
      report({ method, step, ok: true, problems: [] })
      return base(input, init)
    }
    report({ method, step, ok: false, problems: [`${method} is not a method this worker uses`] })
    return refuse(body.id, `${method} is not used by this worker`)
  }
  return {
    fetch: wrapped as typeof fetch,
    expect(x: Expectation) { expectation = x; accepted.clear() },
    clear() { expectation = null; accepted.clear() },
    reports: () => reports.slice(),
  }
}

// ---------- installation: the admin-key processes on Server 02 (charters-keys, charters-revoke), chain 97 only ----------

type Guard = ReturnType<typeof relayGuard>
type Step = Expectation['step']
let active: { guard: Guard; nonceOf: (wallet: Address) => Promise<number>; inspect: ReadonlySet<Step> } | null = null

/**
 * Puts the guard in front of every request to the chain 97 relay for the rest of this process. Only for processes
 * that hold an admin key: the watcher, which holds only session keys bounded on chain by act() on one Charter, does
 * not install it. `inspect` lists the steps checked and then refused, so nothing of that step is signed.
 */
export function installRelayGuard(o: { relayUrl: string; nonceOf: (wallet: Address) => Promise<number>; inspect?: Iterable<Step>; onReport?: (r: GuardReport) => void }): Guard {
  if (active) throw new Error('the relay guard is already installed')
  const inspect = new Set(o.inspect ?? [])
  const guard = relayGuard({ relayUrl: o.relayUrl, mode: 'enforce', onReport: o.onReport, inspectSteps: inspect })
  globalThis.fetch = guard.fetch
  active = { guard, nonceOf: o.nonceOf, inspect }
  return guard
}
export const relayGuardInstalled = () => active !== null
export const relayGuardInspects = (step: Step) => active !== null && active.inspect.has(step)

interface SignerLike { address: Address; publicKey: Hex }
const formsOf = (s: SignerLike) => keyForms(s.publicKey, s.address)
const sessionForms = (session: unknown): Hex[] => {
  const pk = typeof session === 'string' ? session : (session as { publicKey?: unknown } | null)?.publicKey
  if (!isHex(pk) || (pk.length - 2) / 2 !== 65) throw new Error('relay guard: the session public key is not known')
  return keyForms(pk, publicKeyToAddress(pk))
}

/**
 * Wraps an Altana client so each admin-key call names its step to the guard first: what the call's own arguments say
 * the wallet is about to sign. A call the guard has no expectation for (registerSessionKey, the fallback registration
 * a strict pass never makes) is refused before it reaches the relay.
 */
export function guardAltana<T extends object>(client: T): T {
  if (!active) return client
  const { guard, nonceOf } = active
  const run = async <R>(x: Expectation, f: () => Promise<R>): Promise<R> => { guard.expect(x); try { return await f() } finally { guard.clear() } }
  return new Proxy(client, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown
      if (typeof v !== 'function') return v
      const call = (...args: unknown[]) => (v as (...a: unknown[]) => Promise<unknown>).apply(target, args)
      if (prop === 'createWallet') return async (o: { signer: SignerLike }) => run({ step: 'wallet', wallet: o.signer.address, adminKeys: formsOf(o.signer), walletNonce: await nonceOf(o.signer.address) }, () => call(o))
      if (prop === 'grantSession') return async (o: { wallet: { address: Address }; signer: SignerLike; permissions: { calls?: Array<{ to?: string; signature?: string }>; spend?: Array<{ limit: bigint }> }; expiry: number; sessionSigner: SignerLike }) => {
        const calls = o.permissions.calls ?? []
        if (calls.length !== 1 || calls[0]?.signature !== 'act()' || !isAddress(String(calls[0]?.to))) throw new Error('relay guard: a grant must allow exactly act() on one Charter')
        const feeSpendMax = (o.permissions.spend ?? []).reduce((m, s) => (s.limit > m ? s.limit : m), 0n)
        return run({ step: 'grant', wallet: o.wallet.address, adminKeys: formsOf(o.signer), sessionKeys: formsOf(o.sessionSigner), charter: getAddress(String(calls[0]!.to)), expiry: o.expiry, feeSpendMax }, () => call(o))
      }
      if (prop === 'revokeSession') return async (o: { wallet: { address: Address }; signer: SignerLike; session: unknown }) =>
        run({ step: 'revoke', wallet: o.wallet.address, adminKeys: formsOf(o.signer), sessionKeys: sessionForms(o.session) }, () => call(o))
      if (prop === 'registerSessionKey' || prop === 'execute') return async () => { throw new Error(`relay guard: ${String(prop)} is not used by an admin-key process on chain 97`) }
      return v.bind(target)
    },
  })
}
