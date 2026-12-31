import { describe, expect, it, vi } from 'vitest'
import {
  encodeAbiParameters, encodeFunctionData, getAddress, hashTypedData, keccak256, padHex, parseAbi, parseAbiParameters, parseEther, toHex, type Address, type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { hashAuthorization } from 'viem/utils'
import {
  ACT_SELECTOR, ALTANA_97, ANY_SELECTOR, INTENT_TYPES, SIGNED_CALL_TYPES, authorizationDigest, checkPreparedCalls, checkPreparedUpgrade,
  guardAltana, installRelayGuard, keyForms, keyHash, relayGuard, type Expectation,
} from './relay-guard'

const admin = privateKeyToAccount(`0x${'11'.repeat(32)}`)
const session = privateKeyToAccount(`0x${'22'.repeat(32)}`)
const stranger = privateKeyToAccount(`0x${'33'.repeat(32)}`)
const charter = getAddress('0x1111111111111111111111111111111111111111')
const wallet = admin.address
const NOW = 1_800_000_000
const EXPIRY = NOW + 30 * 86_400
const FEE = parseEther('0.00116')
const ZERO = '0x0000000000000000000000000000000000000000'
const CALLS = parseAbiParameters('(address to, uint256 value, bytes data)[]')
const SIGNED_CALL = parseAbiParameters('(address eoa, bytes executionData, uint256 nonce, bytes signature)')
const acct = parseAbi([
  'function authorize((uint40 expiry, uint8 keyType, bool isSuperAdmin, bytes publicKey) key)',
  'function setCanExecute(bytes32 keyHash, address target, bytes4 fnSel, bool can)',
  'function setSpendLimit(bytes32 keyHash, address token, uint8 period, uint256 limit)',
  'function setCallChecker(bytes32 keyHash, address target, address checker)',
  'function revoke(bytes32 keyHash)',
])
const ctrl = parseAbi([
  'function initialRegisterKey(bytes32 keyId, address validator, bytes metadata, bytes publicKey, uint40 expiry) payable',
  'function registerKey(bytes32 keyId, address validator, bytes metadata, bytes publicKey, uint40 expiry) payable',
])
const erc20 = parseAbi(['function transfer(address,uint256)'])
const adminForms = keyForms(admin.publicKey, admin.address)
const sessionForms = keyForms(session.publicKey, session.address)
const adminPad = padHex(admin.address.toLowerCase() as Hex, { size: 32 })
const sh = keyHash(2, session.publicKey)
const MULTI = 0xc1d0n << 240n
type C = { to: Address; value: bigint; data: Hex }
const self = (data: Hex): C => ({ to: ZERO, value: 0n, data })
const upgradePreCallCalls: C[] = [self(encodeFunctionData({ abi: acct, functionName: 'authorize', args: [{ expiry: 0, keyType: 2, isSuperAdmin: true, publicKey: adminPad }] }))]
const grantCalls = (): C[] => [
  { to: ALTANA_97.keyStoreController, value: FEE, data: encodeFunctionData({ abi: ctrl, functionName: 'initialRegisterKey', args: [keccak256(admin.publicKey), ZERO, '0x', admin.publicKey, 0] }) },
  self(encodeFunctionData({ abi: acct, functionName: 'authorize', args: [{ expiry: EXPIRY, keyType: 2, isSuperAdmin: false, publicKey: session.publicKey }] })),
  self(encodeFunctionData({ abi: acct, functionName: 'setCanExecute', args: [sh, charter, ACT_SELECTOR, true] })),
  self(encodeFunctionData({ abi: acct, functionName: 'setCanExecute', args: [sh, ALTANA_97.orchestrator, ANY_SELECTOR, true] })),
  self(encodeFunctionData({ abi: acct, functionName: 'setSpendLimit', args: [sh, ZERO, 2, parseEther('0.005')] })),
  { to: ALTANA_97.keyStoreController, value: FEE, data: encodeFunctionData({ abi: ctrl, functionName: 'registerKey', args: [keccak256(session.publicKey), ZERO, '0x', session.publicKey, EXPIRY] }) },
]
const grantX: Expectation = { step: 'grant', wallet, adminKeys: adminForms, sessionKeys: sessionForms, charter, expiry: EXPIRY, feeSpendMax: parseEther('0.005') }
const walletX: Expectation = { step: 'wallet', wallet, adminKeys: adminForms, walletNonce: 0 }
const revokeX: Expectation = { step: 'revoke', wallet, adminKeys: adminForms, sessionKeys: sessionForms }
const domain = (multichain: boolean) => ({ name: 'Orchestrator', version: '0.5.5', verifyingContract: getAddress(ALTANA_97.orchestrator), ...(multichain ? {} : { chainId: 97 }) })
const encodedPreCall = encodeAbiParameters(SIGNED_CALL, [{ eoa: ZERO, executionData: encodeAbiParameters(CALLS, [upgradePreCallCalls]), nonce: MULTI, signature: '0x1234' }])

function intentAnswer(o: { calls?: C[]; intent?: Record<string, unknown>; quote?: Record<string, unknown>; digest?: Hex; preCalls?: Hex[] } = {}) {
  const calls = o.calls ?? grantCalls()
  const it: Record<string, unknown> = {
    eoa: wallet, executionData: encodeAbiParameters(CALLS, [calls]), nonce: '0x5', payer: ZERO, paymentToken: ZERO, paymentMaxAmount: toHex(parseEther('0.001')),
    combinedGas: '0x30d40', encodedPreCalls: o.preCalls ?? [encodedPreCall], encodedFundTransfers: [], settler: ZERO, expiry: toHex(NOW + 600),
    funder: ZERO, funderSignature: '0x', settlerContext: '0x', paymentSignature: '0x', signature: '0x', isMultichain: false,
    supportedAccountImplementation: ALTANA_97.accountImplementation, paymentAmount: '0x1', paymentRecipient: ZERO,
    ...o.intent,
  }
  const nonce = BigInt(String(it['nonce']))
  const message = {
    multichain: nonce >> 240n === 0xc1d0n, eoa: getAddress(String(it['eoa'])), calls: (o.intent?.['executionData'] ? undefined : calls) ?? calls, nonce,
    payer: getAddress(String(it['payer'])), paymentToken: getAddress(String(it['paymentToken'])), paymentMaxAmount: BigInt(String(it['paymentMaxAmount'])),
    combinedGas: BigInt(String(it['combinedGas'])), encodedPreCalls: it['encodedPreCalls'] as Hex[], encodedFundTransfers: it['encodedFundTransfers'] as Hex[],
    settler: getAddress(String(it['settler'])), expiry: BigInt(String(it['expiry'])),
  }
  const digest = o.digest ?? hashTypedData({ domain: domain(message.multichain), types: INTENT_TYPES, primaryType: 'Intent', message })
  return { digest, context: { quote: { chainId: 97, orchestrator: ALTANA_97.orchestrator, intent: it, ...o.quote } }, capabilities: {}, typedData: {} }
}
function upgradeAnswer(o: { auth?: Partial<{ address: string; chainId: number; nonce: number }>; calls?: C[]; digests?: Record<string, Hex>; preNonce?: bigint } = {}) {
  const auth = { address: ALTANA_97.proxy, chainId: 97, nonce: 0, ...o.auth }
  const calls = o.calls ?? upgradePreCallCalls
  const preNonce = o.preNonce ?? MULTI
  const pre = { eoa: ZERO, executionData: encodeAbiParameters(CALLS, [calls]), nonce: toHex(preNonce), signature: '0x' }
  const exec = hashTypedData({ domain: domain(preNonce >> 240n === 0xc1d0n), types: SIGNED_CALL_TYPES, primaryType: 'SignedCall', message: { multichain: preNonce >> 240n === 0xc1d0n, eoa: ZERO, calls, nonce: preNonce } })
  return { chainId: 97, capabilities: {}, typedData: {}, context: { address: wallet, chainId: 97, authorization: auth, preCall: pre }, digests: o.digests ?? { auth: authorizationDigest({ chainId: auth.chainId, address: getAddress(auth.address), nonce: auth.nonce }), exec } }
}
const bad = (r: { bad: string[] }) => r.bad.join(' | ')

describe('the pinned EIP-712 definitions are the chain 97 contracts\' own', () => {
  it('the Intent and SignedCall type strings hash to the Orchestrator typehashes read on chain on 31 Dec', () => {
    const call = 'Call(address to,uint256 value,bytes data)'
    const enc = (name: string, fields: readonly { name: string; type: string }[]) => `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`
    expect(keccak256(toHex(enc('Intent', INTENT_TYPES.Intent) + call))).toBe(ALTANA_97.intentTypehash)
    expect(keccak256(toHex(enc('SignedCall', SIGNED_CALL_TYPES.SignedCall) + call))).toBe(ALTANA_97.signedCallTypehash)
    expect(keccak256(toHex(call))).toBe(ALTANA_97.callTypehash)
  })
  it('the EIP-7702 authorization digest agrees with viem\'s own', () => {
    for (const a of [{ chainId: 97, address: getAddress(ALTANA_97.proxy), nonce: 0 }, { chainId: 0, address: getAddress(ALTANA_97.proxy), nonce: 7 }]) {
      expect(authorizationDigest(a)).toBe(hashAuthorization({ chainId: a.chainId, contractAddress: a.address, nonce: a.nonce }))
    }
  })
})

describe('a grant answer is accepted only when it is exactly the grant', () => {
  it('accepts the grant: the session key, act() on the Charter, the orchestrator permission porto adds, fee limits, KeyStore', () => {
    expect(bad(checkPreparedCalls(intentAnswer(), grantX, NOW))).toBe('')
  })
  const cases: Array<[string, () => ReturnType<typeof intentAnswer>, RegExp]> = [
    ['a digest that is not the intent\'s', () => intentAnswer({ digest: keccak256('0x01') }), /digest is not the digest/],
    ['a token transfer slipped in', () => intentAnswer({ calls: [...grantCalls(), { to: getAddress('0x2222222222222222222222222222222222222222'), value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [stranger.address, 1n] }) }] }), /neither the wallet nor KeyStore/],
    ['act() on another contract', () => intentAnswer({ calls: grantCalls().map((c, i) => (i === 2 ? self(encodeFunctionData({ abi: acct, functionName: 'setCanExecute', args: [sh, stranger.address, ACT_SELECTOR, true] })) : c)) }), /not act\(\) on the Charter|allows act\(\) on the Charter 0 times/],
    ['any selector on the Charter', () => intentAnswer({ calls: grantCalls().map((c, i) => (i === 2 ? self(encodeFunctionData({ abi: acct, functionName: 'setCanExecute', args: [sh, charter, ANY_SELECTOR, true] })) : c)) }), /not act\(\)/],
    ['the session key as a super admin', () => intentAnswer({ calls: grantCalls().map((c, i) => (i === 1 ? self(encodeFunctionData({ abi: acct, functionName: 'authorize', args: [{ expiry: EXPIRY, keyType: 2, isSuperAdmin: true, publicKey: session.publicKey }] })) : c)) }), /not the session key/],
    ['a longer expiry than the Charter', () => intentAnswer({ calls: grantCalls().map((c, i) => (i === 1 ? self(encodeFunctionData({ abi: acct, functionName: 'authorize', args: [{ expiry: EXPIRY + 1, keyType: 2, isSuperAdmin: false, publicKey: session.publicKey }] })) : c)) }), /not the session key/],
    ['a stranger\'s key authorized', () => intentAnswer({ calls: [...grantCalls(), self(encodeFunctionData({ abi: acct, functionName: 'authorize', args: [{ expiry: EXPIRY, keyType: 2, isSuperAdmin: false, publicKey: stranger.publicKey }] }))] }), /not the session key/],
    ['a call checker', () => intentAnswer({ calls: [...grantCalls(), self(encodeFunctionData({ abi: acct, functionName: 'setCallChecker', args: [sh, charter, stranger.address] }))] }), /setCallChecker/],
    ['a spend limit above the fee cap', () => intentAnswer({ calls: grantCalls().map((c, i) => (i === 4 ? self(encodeFunctionData({ abi: acct, functionName: 'setSpendLimit', args: [sh, ZERO, 2, parseEther('1')] })) : c)) }), /above the fee cap/],
    ['a KeyStore fee far above the quote', () => intentAnswer({ calls: grantCalls().map((c, i) => (i === 5 ? { ...c, value: parseEther('0.5') } : c)) }), /fee .* above the cap/],
    ['a KeyStore registration of a stranger\'s key', () => intentAnswer({ calls: grantCalls().map((c, i) => (i === 5 ? { ...c, data: encodeFunctionData({ abi: ctrl, functionName: 'registerKey', args: [keccak256(stranger.publicKey), ZERO, '0x', stranger.publicKey, EXPIRY] }) } : c)) }), /registers a key that is not the session key/],
    ['a multichain nonce', () => intentAnswer({ intent: { nonce: toHex(MULTI + 5n) } }), /multichain nonce/],
    ['an intent valid for a day', () => intentAnswer({ intent: { expiry: toHex(NOW + 86_400) } }), /not within 30 minutes/],
    ['another payer', () => intentAnswer({ intent: { payer: stranger.address } }), /another account pays/],
    ['a token fee', () => intentAnswer({ intent: { paymentToken: '0x07c4e07173139F05c05511052c8721517e31F524' } }), /not tBNB/],
    ['a fee ceiling above the cap', () => intentAnswer({ intent: { paymentMaxAmount: toHex(parseEther('0.05')) } }), /fee ceiling/],
    ['fund transfers', () => intentAnswer({ intent: { encodedFundTransfers: ['0x01'] } }), /fund transfers/],
    ['a settler', () => intentAnswer({ intent: { settler: stranger.address } }), /settler/],
    ['another account', () => intentAnswer({ intent: { eoa: stranger.address } }), /another account/],
    ['another implementation', () => intentAnswer({ intent: { supportedAccountImplementation: stranger.address } }), /implementation/],
    ['a quote for chain 56', () => intentAnswer({ quote: { chainId: 56 } }), /not 97/],
    ['another orchestrator', () => intentAnswer({ quote: { orchestrator: stranger.address } }), /another orchestrator/],
    ['a preCall authorizing a stranger as admin', () => intentAnswer({ preCalls: [encodeAbiParameters(SIGNED_CALL, [{ eoa: ZERO, executionData: encodeAbiParameters(CALLS, [[self(encodeFunctionData({ abi: acct, functionName: 'authorize', args: [{ expiry: 0, keyType: 2, isSuperAdmin: true, publicKey: padHex(stranger.address.toLowerCase() as Hex, { size: 32 }) }] }))]]), nonce: MULTI, signature: '0x' }])] }), /preCall 1: .*not this wallet's own admin key/],
    ['a preCall for another account', () => intentAnswer({ preCalls: [encodeAbiParameters(SIGNED_CALL, [{ eoa: stranger.address, executionData: encodeAbiParameters(CALLS, [upgradePreCallCalls]), nonce: MULTI, signature: '0x' }])] }), /preCall for another account/],
    ['calls that are not canonically encoded', () => intentAnswer({ intent: { executionData: `${encodeAbiParameters(CALLS, [grantCalls()])}00` as Hex } }), /cannot be decoded|canonically/],
    ['no act() permission at all', () => intentAnswer({ calls: grantCalls().filter((_c, i) => i !== 2) }), /act\(\) on the Charter 0 times/],
    ['no KeyStore registration', () => intentAnswer({ calls: grantCalls().filter((_c, i) => i !== 5) }), /registers the session key in KeyStore 0 times/],
  ]
  for (const [name, make, why] of cases) it(`refuses ${name}`, () => expect(bad(checkPreparedCalls(make(), grantX, NOW))).toMatch(why))
  it('refuses a grant answer during a wallet set-up or a revocation', () => {
    expect(bad(checkPreparedCalls(intentAnswer(), walletX, NOW))).toMatch(/authorizes a key that is not this wallet's own admin key|outside/)
    expect(bad(checkPreparedCalls(intentAnswer(), revokeX, NOW))).toMatch(/during a revocation|outside/)
  })
})

describe('a revocation answer is accepted only when it revokes exactly that key', () => {
  const revokeCalls = (): C[] => [
    self(encodeFunctionData({ abi: acct, functionName: 'revoke', args: [sh] })),
    { to: ALTANA_97.keyStore, value: 0n, data: encodeFunctionData({ abi: parseAbi(['function revokeKey(address user, bytes32 keyId)']), functionName: 'revokeKey', args: [wallet, keccak256(session.publicKey)] }) },
  ]
  it('accepts the revocation', () => expect(bad(checkPreparedCalls(intentAnswer({ calls: revokeCalls(), preCalls: [] }), revokeX, NOW))).toBe(''))
  it('refuses revoking the admin key', () => {
    const calls = [self(encodeFunctionData({ abi: acct, functionName: 'revoke', args: [keyHash(2, adminPad)] }))]
    expect(bad(checkPreparedCalls(intentAnswer({ calls, preCalls: [] }), revokeX, NOW))).toMatch(/other than the session/)
  })
})

describe('a wallet set-up answer is accepted only when it is the pinned delegation and the wallet\'s own admin key', () => {
  it('accepts a chain 97 delegation to the pinned proxy with the wallet\'s own key', () => expect(bad(checkPreparedUpgrade(upgradeAnswer(), walletX))).toBe(''))
  const cases: Array<[string, () => ReturnType<typeof upgradeAnswer>, RegExp]> = [
    ['a delegation valid on every chain (chain id 0)', () => upgradeAnswer({ auth: { chainId: 0 } }), /chain id 0, not 97 \(0 is valid on every chain\)/],
    ['a delegation to another contract', () => upgradeAnswer({ auth: { address: stranger.address } }), /not the pinned account proxy/],
    ['a delegation with another nonce', () => upgradeAnswer({ auth: { nonce: 3 } }), /nonce 3/],
    ['a delegation digest that is not the delegation\'s', () => upgradeAnswer({ digests: { auth: keccak256('0x02'), exec: upgradeAnswer().digests.exec! } }), /delegation digest/],
    ['a set-up digest that is not the preCall\'s', () => upgradeAnswer({ digests: { auth: upgradeAnswer().digests.auth!, exec: keccak256('0x03') } }), /set-up digest/],
    ['a set-up that also authorizes a stranger', () => upgradeAnswer({ calls: [...upgradePreCallCalls, self(encodeFunctionData({ abi: acct, functionName: 'authorize', args: [{ expiry: 0, keyType: 2, isSuperAdmin: true, publicKey: padHex(stranger.address.toLowerCase() as Hex, { size: 32 }) }] }))] }), /not this wallet's own admin key/],
    ['a set-up with a token transfer', () => upgradeAnswer({ calls: [...upgradePreCallCalls, { to: stranger.address, value: 1n, data: '0x' }] }), /neither the wallet nor KeyStore/],
    ['a third digest to sign', () => ({ ...upgradeAnswer(), digests: { ...upgradeAnswer().digests, extra: keccak256('0x04') } }), /not exactly the delegation and the set-up call/],
  ]
  for (const [name, make, why] of cases) it(`refuses ${name}`, () => expect(bad(checkPreparedUpgrade(make(), walletX))).toMatch(why))
})

describe('the guard in front of the relay', () => {
  const RELAY = 'https://relay.example.invalid/rpc'
  function relay(answers: Record<string, unknown>) {
    const sent: string[] = []
    const base = vi.fn(async (_u: unknown, init?: { body?: unknown }) => {
      const b = JSON.parse(String(init?.body))
      sent.push(b.method)
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: answers[b.method] ?? 'ok' }))
    })
    return { base: base as unknown as typeof fetch, sent }
  }
  const post = (f: typeof fetch, method: string, params: unknown[] = [{}]) => f(RELAY, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json() as Promise<{ result?: unknown; error?: { message: string } }>)

  it('lets the accepted grant through, and only that payload', async () => {
    const a = intentAnswer()
    const r = relay({ wallet_prepareCalls: a })
    const g = relayGuard({ relayUrl: RELAY, mode: 'enforce', base: r.base, now: () => NOW })
    g.expect(grantX)
    expect((await post(g.fetch, 'wallet_prepareCalls')).result).toBeTruthy()
    const swapped = intentAnswer({ intent: { paymentMaxAmount: toHex(parseEther('0.002')) } })
    expect((await post(g.fetch, 'wallet_sendPreparedCalls', [{ context: swapped.context, signature: '0x' }])).error?.message).toMatch(/not the accepted payload/)
    expect((await post(g.fetch, 'wallet_sendPreparedCalls', [{ context: a.context, signature: '0x' }])).result).toBe('ok')
    expect((await post(g.fetch, 'wallet_sendPreparedCalls', [{ context: a.context, signature: '0x' }])).error?.message).toMatch(/not the accepted payload/) // once only
    expect(r.sent).toEqual(['wallet_prepareCalls', 'wallet_sendPreparedCalls'])
  })
  it('refuses a prepared answer it was not told to expect, and any method it does not know; reads pass', async () => {
    const r = relay({ wallet_prepareCalls: intentAnswer(), wallet_getCapabilities: { '0x61': {} } })
    const g = relayGuard({ relayUrl: RELAY, mode: 'enforce', base: r.base, now: () => NOW })
    expect((await post(g.fetch, 'wallet_prepareCalls')).error?.message).toMatch(/no step was expected/)
    expect((await post(g.fetch, 'wallet_sendCalls')).error?.message).toMatch(/not used/)
    expect((await post(g.fetch, 'wallet_getCapabilities', [['0x61']])).result).toEqual({ '0x61': {} })
    expect(r.sent).toEqual(['wallet_getCapabilities'])
  })
  it('a bad answer is refused before the SDK can sign it', async () => {
    const r = relay({ wallet_prepareCalls: intentAnswer({ intent: { payer: stranger.address } }) })
    const g = relayGuard({ relayUrl: RELAY, mode: 'enforce', base: r.base, now: () => NOW })
    g.expect(grantX)
    expect((await post(g.fetch, 'wallet_prepareCalls')).error?.message).toMatch(/Marque relay guard refused: .*another account pays/)
  })
  it('in a relay check a good answer is reported and still refused, and nothing is submitted', async () => {
    const reports: unknown[] = []
    const r = relay({ wallet_prepareCalls: intentAnswer() })
    const g = relayGuard({ relayUrl: RELAY, mode: 'enforce', inspectSteps: new Set(['grant']), base: r.base, now: () => NOW, onReport: (x) => reports.push(x) })
    g.expect(grantX)
    expect((await post(g.fetch, 'wallet_prepareCalls')).error?.message).toMatch(/relay check only: the answer passed/)
    expect((await post(g.fetch, 'wallet_sendPreparedCalls', [{ context: intentAnswer().context }])).error).toBeTruthy()
    expect(reports[0]).toMatchObject({ method: 'wallet_prepareCalls', step: 'grant', ok: true, problems: [] })
    expect(r.sent).toEqual(['wallet_prepareCalls'])
  })
  it('the wallet set-up goes through only with the accepted delegation', async () => {
    const a = upgradeAnswer()
    const r = relay({ wallet_prepareUpgradeAccount: a })
    const g = relayGuard({ relayUrl: RELAY, mode: 'enforce', base: r.base, now: () => NOW })
    g.expect(walletX)
    expect((await post(g.fetch, 'wallet_prepareUpgradeAccount')).result).toBeTruthy()
    const other = upgradeAnswer({ auth: { chainId: 0 } })
    expect((await post(g.fetch, 'wallet_upgradeAccount', [{ context: other.context, signatures: {} }])).error).toBeTruthy()
    expect((await post(g.fetch, 'wallet_upgradeAccount', [{ context: { ...a.context, account: { address: wallet } }, signatures: {} }])).result).toBe('ok')
  })
  it('requests to other hosts are not touched', async () => {
    const r = relay({})
    const g = relayGuard({ relayUrl: RELAY, mode: 'enforce', base: r.base })
    await g.fetch('https://bsc-testnet-rpc.example.invalid/', { method: 'POST', body: JSON.stringify({ method: 'eth_sendRawTransaction' }) })
    expect(r.sent).toEqual(['eth_sendRawTransaction'])
  })
})

describe('guardAltana names each admin step from the call itself', () => {
  it('sets the grant expectation from the grant\'s own arguments and refuses a fallback registration', async () => {
    const realFetch = globalThis.fetch
    try {
      const reports: Array<{ step: string }> = []
      installRelayGuard({ relayUrl: 'https://relay.example.invalid/rpc', nonceOf: async () => 0, onReport: (r) => reports.push(r) })
      const seen: string[] = []
      const fake = {
        grantSession: async (_o?: unknown) => { const r = await fetch('https://relay.example.invalid/rpc', { method: 'POST', body: JSON.stringify({ id: 1, method: 'wallet_prepareCalls', params: [{}] }) }); seen.push(((await r.json()) as { error?: { message: string } }).error?.message ?? 'ok'); return {} },
        registerSessionKey: async () => ({}),
      }
      const g = guardAltana(fake)
      await expect(g.registerSessionKey()).rejects.toThrow(/not used by an admin-key process/)
      await expect(g.grantSession({ wallet: { address: wallet }, signer: admin, sessionSigner: session, expiry: EXPIRY, permissions: { calls: [{ to: charter, signature: 'act()' }, { to: stranger.address, signature: 'x()' }] } } as never)).rejects.toThrow(/exactly act\(\) on one Charter/)
      expect(seen).toEqual([])
    } finally { globalThis.fetch = realFetch }
  })
})
