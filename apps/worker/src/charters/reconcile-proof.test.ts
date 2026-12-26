import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import {
  ACT_SELECTOR, ALTANA_TESTNET_PROXY, ALTANA_TESTNET_RELAY, HISTORY_PAGE, ProofUnavailable, UNKNOWN_CROSS_CHAIN, UNKNOWN_SETUP_CALL,
  collectProtocolProof, protocolProofProblems, twoHosts, type ChainReader, type ProofRequest, type ProtocolProof,
} from './protocol-proof'
import { parseRecord, readReconciled, revalidateReconciled, type ReconciliationRecord } from './reconcile'
import { stillValid } from './v2/keys'

// Offline: the database, chain readers and relay are stubs; the record files are real (a temporary Charters folder).
// What is tested (orchestrator review, 26 Dec 2026): the proof fails closed. An unavailable, partial, malformed or
// inconsistent answer refuses it; "no authorization" is never inferred from an error; the history must be shown
// complete and must contain this row's own attempt (an unrelated earlier 300 does not count); deadlines are checked
// against the pinned block's time; the chain is read at one block by two readers that must agree; unknowns are kept;
// and a record is read again, fresh, before a claim may use it.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const OTHER = '0x5d0a8a1d3a42c36a1c4bde3dbd9e8f6e6f6f0001'
const BOUND = '0x788ab81e9ebeacaa6e9a3fe5db072d0d692eac5d'
const ORCH = `0x${'0c'.repeat(20)}`
const AT = '2026-12-11T12:09:58.123456Z' // the failed row's stamp
const NOW = new Date('2026-12-26T19:00:00.000Z')
const CHAIN_NOW = Math.floor(NOW.getTime() / 1000) - 12 // the pinned block's timestamp
const SENT = 1796990987 // 11 Dec 12:09:47 UTC: the rejected request
const DEADLINE = 1796991587 // its signed request's deadline, ten minutes later
const SIG = `0x${'ab'.repeat(65)}`
const ID = `0x${'5e'.repeat(32)}`
const KEYHASH = `0x${'4b'.repeat(32)}`
const execFor = (charter: string) => `0x${'11'.repeat(40)}${charter.slice(2)}${ACT_SELECTOR.slice(2)}${'00'.repeat(28)}`
const ERROR = 'Session grant did not confirm: status=FAILED (relay code 300)'
const ctx = { error: ERROR, charter: RANGE, wallet: BOUND, priorUpdatedAt: AT, recordedAt: NOW.toISOString() }

const request = (over: Partial<ProofRequest> & { signedOver?: Partial<ProofRequest['signed'][number]> } = {}): ProofRequest => {
  const { signedOver, ...rest } = over
  return { id: ID, index: 0, status: 300, at: SENT, keyHash: KEYHASH, forCharter: true, signed: [{ chainId: 97, eoa: BOUND, nonce: '0x0', multichain: false, deadline: DEADLINE, orchestrator: ORCH, ...signedOver }], ...rest }
}
/** A proof that holds: the wallet's nonce on chain 97 is past the kept authorization's (after a nonce advance). */
const proof = (over: { chain?: Partial<ProtocolProof['chain']>; relay?: Partial<ProtocolProof['relay']>; unknowns?: string[] } = {}): ProtocolProof => ({
  version: 2, relayCode: 300, wallet: BOUND,
  chain: { block: '150770000', blockHash: `0x${'b1'.repeat(32)}`, blockTime: CHAIN_NOW, readers: 2, nonce: 1, pendingNonce: 1, code: '0x', keyStoreKeys: 0, ...over.chain },
  relay: {
    url: ALTANA_TESTNET_RELAY, readAt: NOW.toISOString(), answersSha256: 'c'.repeat(64),
    history: { page: HISTORY_PAGE, returned: 1, tailEmpty: true },
    requests: [request()],
    authorization: { state: 'kept', chainId: 0, nonce: 0, delegate: ALTANA_TESTNET_PROXY, applicableOn97: false },
    ...over.relay,
  },
  unknowns: over.unknowns ?? [UNKNOWN_CROSS_CHAIN, UNKNOWN_SETUP_CALL],
})
const record = (evidence: ReconciliationRecord['evidence']): ReconciliationRecord => ({
  version: 1, chainId: 97, charter: RANGE, kind: 'range', priorStatus: 'failed', priorUpdatedAt: AT, snapshot: { status: 'failed', error: ERROR, wallet_address: BOUND }, evidence, recordedAt: NOW.toISOString(),
})
const two = (q: ProofRequest) => ({ requests: [request(), { ...q, index: 1, id: `0x${'6f'.repeat(32)}` }], history: { page: HISTORY_PAGE, returned: 2, tailEmpty: true } })

describe('a protocol proof is accepted only when complete', () => {
  it('a complete proof is accepted on its own, never together with or without a kind of evidence', () => {
    expect(protocolProofProblems(proof(), ctx)).toEqual([])
    expect(parseRecord(record({ protocolProof: proof(), keyStore: null }))).toMatchObject({ charter: RANGE })
    expect(parseRecord(record({ protocolProof: proof(), altanaConfirmation: 'Altana support confirmed it is final', keyStore: null }))).toBeNull()
    expect(parseRecord(record({ keyStore: null }))).toBeNull()
  })

  it.each([
    // the row and the wallet
    ['the failed row is not a code 300 failure', proof(), { ...ctx, error: 'relay timeout' }, /code 300/],
    ['a proof read for another wallet', proof(), { ...ctx, wallet: `0x${'9'.repeat(40)}` }, /another wallet/],
    // the chain, pinned and corroborated
    ['the chain not corroborated by two readers', proof({ chain: { readers: 1 as 2 } }), ctx, /two readers/],
    ['no block hash', proof({ chain: { blockHash: '' } }), ctx, /two readers/],
    ['a transaction waiting', proof({ chain: { pendingNonce: 2 } }), ctx, /pending nonce/],
    ['the wallet already delegated', proof({ chain: { code: `0xef0100${ALTANA_TESTNET_PROXY.slice(2)}` } }), ctx, /has code/],
    ['a KeyStore key', proof({ chain: { keyStoreKeys: 1 } }), ctx, /KeyStore key/],
    ['the host clock far from the chain', proof({ chain: { blockTime: CHAIN_NOW - 3600 } }), ctx, /host clock/],
    // freshness
    ['readings older than ten minutes', proof({ relay: { readAt: '2026-12-26T18:49:00.000Z' } }), ctx, /ten minutes/],
    ['readings newer than the record', proof({ relay: { readAt: '2026-12-26T19:00:01.000Z' } }), ctx, /newer/],
    ['another relay', proof({ relay: { url: 'https://relay.example.invalid' } }), ctx, /relay reading is incomplete/],
    // completeness of the history
    ['a full history page (it may continue)', proof({ relay: { history: { page: HISTORY_PAGE, returned: HISTORY_PAGE, tailEmpty: true } } }), ctx, /not shown complete/],
    ['more history after the page', proof({ relay: { history: { page: HISTORY_PAGE, returned: 1, tailEmpty: false } } }), ctx, /not shown complete/],
    ['a page of another size', proof({ relay: { history: { page: 50, returned: 1, tailEmpty: true } } }), ctx, /not shown complete/],
    ['a gap in the history', proof({ relay: { requests: [request({ index: 1 })] } }), ctx, /gap/],
    ['a repeated request', proof({ relay: { ...two(request()), requests: [request(), request({ index: 1 })] } }), ctx, /repeats/],
    ['no request at all', proof({ relay: { requests: [], history: { page: HISTORY_PAGE, returned: 0, tailEmpty: true } } }), ctx, /no request for the wallet/],
    // correlation with this row's attempt
    ['only an unrelated earlier 300 (another Charter)', proof({ relay: { requests: [request({ forCharter: false })] } }), ctx, /unrelated earlier 300/],
    ['a 300 for this Charter a day before the failed row', proof({ relay: { requests: [request({ at: SENT - 86_400, signedOver: { deadline: DEADLINE - 86_400 } })] } }), ctx, /timed with the failed row/],
    ['a 300 for this Charter long after the failed row', proof({ relay: { requests: [request({ at: SENT + 3600, signedOver: { deadline: DEADLINE + 3600 } })] } }), ctx, /timed with the failed row/],
    ['this Charter\'s request, but not a 300', proof({ relay: { requests: [request({ status: 400 })] } }), ctx, /no request with status 300/],
    // every request final and expired by the chain's own time
    ['a request still in flight', proof({ relay: two(request({ status: 100 })) }), ctx, /not final/],
    ['a request confirmed', proof({ relay: two(request({ status: 200 })) }), ctx, /not final/],
    ['a malformed request id', proof({ relay: { requests: [request({ id: '0x1' })] } }), ctx, /malformed/],
    ['a request with no signed request', proof({ relay: two({ ...request(), signed: [] }) }), ctx, /carries no signed request/],
    ['a signed request for chain 56', proof({ relay: two(request({ signedOver: { chainId: 56 } })) }), ctx, /chain 56, not 97/],
    ['a signed request for another account', proof({ relay: two(request({ signedOver: { eoa: OTHER } })) }), ctx, /another account/],
    ['a cross-chain signed request', proof({ relay: two(request({ signedOver: { nonce: `0x${'c1d0'}${'0'.repeat(60)}`, multichain: true } })) }), ctx, /cross-chain/],
    ['a nonce whose cross-chain flag is misstated', proof({ relay: two(request({ signedOver: { nonce: `0x${'c1d0'}${'0'.repeat(60)}`, multichain: false } })) }), ctx, /malformed nonce/],
    ['a deadline of zero', proof({ relay: two(request({ signedOver: { deadline: 0 } })) }), ctx, /no deadline in seconds/],
    ['a deadline in milliseconds', proof({ relay: two(request({ signedOver: { deadline: DEADLINE * 1000 } })) }), ctx, /no deadline in seconds/],
    ['a deadline passed by the host clock but not by the chain', proof({ relay: two(request({ signedOver: { deadline: CHAIN_NOW + 5 } })) }), ctx, /not yet passed by the chain's time/],
    ['a deadline ahead', proof({ relay: two(request({ signedOver: { deadline: CHAIN_NOW + 3600 } })) }), ctx, /not yet passed/],
    // the kept wallet set-up (EIP-7702 authorization)
    ['the kept authorization unknown (the relay answered an error)', proof({ relay: { authorization: { state: 'unknown', reason: 'the relay answered an error' } }, unknowns: [] }), ctx, /unknown.*never taken as absent/],
    ['the kept authorization still applicable on chain 97 (nonce 0, no code)', proof({ chain: { nonce: 0, pendingNonce: 0 }, relay: { authorization: { state: 'kept', chainId: 0, nonce: 0, delegate: ALTANA_TESTNET_PROXY, applicableOn97: true } } }), ctx, /can still be applied on chain 97/],
    ['applicability misstated', proof({ chain: { nonce: 0, pendingNonce: 0 } }), ctx, /does not follow from the chain reading/],
    ['the kept authorization ahead of the wallet nonce', proof({ relay: { authorization: { state: 'kept', chainId: 97, nonce: 5, delegate: ALTANA_TESTNET_PROXY, applicableOn97: false } }, unknowns: [UNKNOWN_SETUP_CALL] }), ctx, /would become applicable/],
    ['an authorization to another delegate', proof({ relay: { authorization: { state: 'kept', chainId: 0, nonce: 0, delegate: `0x${'9'.repeat(40)}`, applicableOn97: false } } }), ctx, /Altana proxy/],
    ['an authorization for chain 56', proof({ relay: { authorization: { state: 'kept', chainId: 56, nonce: 0, delegate: ALTANA_TESTNET_PROXY, applicableOn97: false } } }), ctx, /Altana proxy/],
    // unknowns are kept
    ['the cross-chain unknown dropped', proof({ unknowns: [UNKNOWN_SETUP_CALL] }), ctx, /unknowns/],
    ['the set-up call unknown dropped', proof({ unknowns: [UNKNOWN_CROSS_CHAIN] }), ctx, /unknowns/],
  ])('refused: %s', (_label, p, c, why) => {
    expect(protocolProofProblems(p, c).join('; ')).toMatch(why)
    expect(parseRecord({ ...record({ protocolProof: p, keyStore: null }), snapshot: { status: 'failed', error: c.error, wallet_address: c.wallet } })).toBeNull()
  })

  it('a record in the earlier proof format (version 1, fail-open) is no longer accepted', () => {
    const old = { relayCode: 300, chain: { block: '1', nonce: 0, pendingNonce: 0, code: '0x', keyStoreKeys: 0 }, relay: { url: ALTANA_TESTNET_RELAY, readAt: NOW.toISOString(), answersSha256: 'c'.repeat(64), requests: [], authorization: null } }
    expect(protocolProofProblems(old as never, ctx)).toEqual(['no complete protocol proof (version 2)'])
    expect(parseRecord(record({ protocolProof: old as never, keyStore: null }))).toBeNull()
  })

  it('two readers must be on different hosts', () => {
    expect(twoHosts(['https://a.example/x', 'https://a.example/y', 'https://b.example'])).toEqual(['https://a.example/x', 'https://b.example'])
    expect(() => twoHosts(['https://a.example/x', 'https://a.example/y'])).toThrow(/different hosts/)
  })
})

/** Two chain readers and the relay, answering as on chain 97; each knob breaks one thing. */
function world(o: {
  nonce?: number; pending?: number; secondNonce?: number; secondHash?: string; code?: string
  auth?: 'kept' | 'error' | 'malformed'; authNonce?: number
  history?: unknown[]; tail?: unknown[]; statusFails?: boolean; statusOf?: number; historyFails?: boolean
} = {}) {
  const asked: Array<{ method: string; params: unknown[] }> = []
  const reader = (second: boolean): ChainReader => ({
    getBlockNumber: vi.fn(async () => 150_770_003n),
    getBlock: vi.fn(async () => ({ hash: second && o.secondHash ? o.secondHash : `0x${'b1'.repeat(32)}`, timestamp: BigInt(CHAIN_NOW) })) as never,
    getTransactionCount: vi.fn(async (q: { blockTag?: string }) => (q.blockTag === 'pending' ? (o.pending ?? o.nonce ?? 1) : (second && o.secondNonce !== undefined ? o.secondNonce : (o.nonce ?? 1)))) as never,
    getCode: vi.fn(async () => o.code) as never,
    readContract: vi.fn(async () => []) as never,
  })
  const entry = { id: ID, index: 0, keyHash: KEYHASH, status: 300, timestamp: SENT, transactions: [], capabilities: { quotes: [{ chainId: '0x61', orchestrator: ORCH, intent: { eoa: BOUND, nonce: '0x0', expiry: `0x${DEADLINE.toString(16)}`, executionData: execFor(RANGE), signature: SIG } }] } }
  const relay = vi.fn(async (method: string, params: unknown[]) => {
    asked.push({ method, params })
    if (method === 'wallet_getAuthorization') {
      if (o.auth === 'error') throw new Error('the relay refused wallet_getAuthorization (-32603)')
      if (o.auth === 'malformed') return { authorization: { address: ALTANA_TESTNET_PROXY }, data: '0x' }
      return { authorization: { address: ALTANA_TESTNET_PROXY, chainId: '0x0', nonce: `0x${(o.authNonce ?? 0).toString(16)}`, r: SIG, s: SIG, yParity: 0 }, data: `0x${'dd'.repeat(36)}`, to: ORCH }
    }
    if (method === 'wallet_getCallsHistory') {
      if (o.historyFails) throw new Error('the relay refused wallet_getCallsHistory (500)')
      const p = params[0] as { index: number; limit: number }
      return p.index === 0 ? (o.history ?? [entry]) : (o.tail ?? [])
    }
    if (method === 'wallet_getCallsStatus') {
      if (o.statusFails) throw new Error('the relay refused wallet_getCallsStatus (-32603)')
      return { id: params[0], status: o.statusOf ?? 300 }
    }
    throw new Error(`refused ${method}`)
  })
  return { readers: [reader(false), reader(true)] as const, relay, asked, entry, keyStore: `0x${'6b'.repeat(20)}` as `0x${string}` }
}
const read = (w: ReturnType<typeof world>) => collectProtocolProof(BOUND, RANGE, { readers: w.readers, relay: w.relay as never, keyStore: w.keyStore, now: NOW })

describe('the proof is read completely, or not at all', () => {
  it('a complete reading: pinned block, both readers, the whole history oldest first, each status, the attempt matched; no signature kept', async () => {
    const w = world()
    const p = await read(w)
    expect(protocolProofProblems(p, ctx)).toEqual([])
    expect(p.chain).toMatchObject({ block: '150770000', blockTime: CHAIN_NOW, readers: 2, nonce: 1 })
    expect(p.relay.requests).toEqual([request()])
    expect(p.relay.authorization).toEqual({ state: 'kept', chainId: 0, nonce: 0, delegate: ALTANA_TESTNET_PROXY, applicableOn97: false })
    expect(p.unknowns).toEqual([UNKNOWN_CROSS_CHAIN, UNKNOWN_SETUP_CALL])
    expect(w.asked.filter((a) => a.method === 'wallet_getCallsHistory').map((a) => a.params[0])).toEqual([
      { address: BOUND, index: 0, limit: HISTORY_PAGE, sort: 'asc' }, { address: BOUND, index: 1, limit: 1, sort: 'asc' }])
    for (const r of w.readers) expect(r.getTransactionCount).toHaveBeenCalledWith({ address: BOUND, blockNumber: 150_770_000n })
    const text = JSON.stringify(p)
    expect(text).not.toContain('abababababab')
    expect(text).not.toContain('dddddddddddd')
  })

  it('the kept authorization lookup failing is recorded as unknown and refuses the proof; never as none', async () => {
    for (const auth of ['error', 'malformed'] as const) {
      const p = await read(world({ auth }))
      expect(p.relay.authorization.state).toBe('unknown')
      expect(protocolProofProblems(p, ctx).join('; ')).toMatch(/never taken as absent/)
    }
  })

  it('the kept authorization still applicable at the pinned block (wallet nonce 0, no code) refuses the proof', async () => {
    const p = await read(world({ nonce: 0, pending: 0 }))
    expect(p.relay.authorization).toMatchObject({ state: 'kept', applicableOn97: true })
    expect(protocolProofProblems(p, ctx).join('; ')).toMatch(/can still be applied on chain 97/)
  })

  it.each([
    ['a status lookup failing (no fall back to the history)', { statusFails: true }, /status of request .* could not be read/],
    ['the status answer disagreeing with the history', { statusOf: 400 }, /disagree for request/],
    ['the history unavailable', { historyFails: true }, /history could not be read/],
    ['a partial history entry (no key hash)', { history: [{ id: ID, index: 0, status: 300, timestamp: SENT, transactions: [], capabilities: { quotes: [] } }] }, /entry 0 is incomplete/],
    ['a history entry with no quotes field', { history: [{ id: ID, index: 0, keyHash: KEYHASH, status: 300, timestamp: SENT, transactions: [], capabilities: {} }] }, /entry 0 is incomplete/],
    ['a signed request without its execution data', { history: [{ id: ID, index: 0, keyHash: KEYHASH, status: 300, timestamp: SENT, transactions: [], capabilities: { quotes: [{ chainId: 97, orchestrator: ORCH, intent: { eoa: BOUND, nonce: '0x0', expiry: DEADLINE } }] } }] }, /signed request 0 .* incomplete/],
    ['a deadline that is not a quantity', { history: [{ id: ID, index: 0, keyHash: KEYHASH, status: 300, timestamp: SENT, transactions: [], capabilities: { quotes: [{ chainId: 97, orchestrator: ORCH, intent: { eoa: BOUND, nonce: '0x0', expiry: 'soon', executionData: '0x' } }] } }] }, /signed request 0 .* incomplete/],
    ['the two readers disagreeing on the nonce', { secondNonce: 0 }, /disagree on nonce/],
    ['the two readers on different blocks (hash)', { secondHash: `0x${'b2'.repeat(32)}` }, /disagree on hash/],
  ])('unavailable, nothing inferred: %s', async (_label, o, why) => {
    await expect(read(world(o as never))).rejects.toThrow(ProofUnavailable)
    await expect(read(world(o as never))).rejects.toThrow(why)
  })

  it('one reader used twice is not corroboration', async () => {
    const w = world()
    await expect(collectProtocolProof(BOUND, RANGE, { readers: [w.readers[0], w.readers[0]], relay: w.relay as never, keyStore: w.keyStore, now: NOW })).rejects.toThrow(/two independent chain readers/)
  })

  it('a history that continues past the page, or only an unrelated earlier 300, is read but refused', async () => {
    const w = world()
    expect(protocolProofProblems(await read(world({ tail: [w.entry] })), ctx).join('; ')).toMatch(/not shown complete/)
    const unrelated = { ...w.entry, capabilities: { quotes: [{ ...w.entry.capabilities.quotes[0]!, intent: { ...w.entry.capabilities.quotes[0]!.intent, executionData: execFor(OTHER) } }] } }
    const p = await read(world({ history: [unrelated] }))
    expect(p.relay.requests[0]!.forCharter).toBe(false)
    expect(protocolProofProblems(p, ctx).join('; ')).toMatch(/unrelated earlier 300/)
    expect(protocolProofProblems(await read(world({ history: [] })), ctx).join('; ')).toMatch(/no request for the wallet/)
  })
})

describe('a record is read again, fresh, before a claim may use it', () => {
  const rows = [{ charter: RANGE, at: AT, proof: { wallet: BOUND, error: ERROR } }, { charter: OTHER, at: AT }]
  it('kept with a short window only when the fresh proof holds; an Altana-confirmed record passes through', async () => {
    const events: string[] = []
    const kept = await revalidateReconciled(rows, async () => proof(), (e) => { events.push(e) }, () => NOW)
    expect(kept).toEqual([{ ...rows[0], validUntil: '2026-12-26T19:10:00.000Z' }, rows[1]])
    expect(events).toEqual(['reconciliation_revalidated'])
  })
  it.each([
    ['the fresh proof has a problem', async () => proof({ relay: { requests: [request({ forCharter: false })] } })],
    ['the fresh proof cannot be read', async () => { throw new ProofUnavailable('the relay\'s request history could not be read') }],
    ['no reader in the pass', null],
  ])('dropped for this pass, the record file untouched: %s', async (_label, collect) => {
    const logged: Array<Record<string, unknown>> = []
    const kept = await revalidateReconciled(rows, collect as never, (_e, d) => { logged.push(d) }, () => NOW)
    expect(kept).toEqual([rows[1]])
    expect((logged[0]!['problems'] as string[]).length).toBeGreaterThan(0)
  })
  it('past its window a revalidated record no longer lets a claim take the row', () => {
    const r = [{ charter: RANGE, at: AT, validUntil: '2026-12-26T19:10:00.000Z' }, { charter: OTHER, at: AT }]
    expect(stillValid(r, Date.parse('2026-12-26T19:09:59Z'))).toEqual(r)
    expect(stillValid(r, Date.parse('2026-12-26T19:10:00Z'))).toEqual([r[1]])
  })
})

const dialect = new PgDialect()
const m = vi.hoisted(() => ({ charter: null as Record<string, unknown> | null, key: null as Record<string, unknown> | null, writes: [] as string[] }))
vi.mock('@marque/db', () => ({
  closeDb: vi.fn(async () => undefined),
  chartersDb: () => ({
    execute: async (q: SQL) => {
      const text = dialect.sqlToQuery(q).sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('select kind, final')) return { rows: m.charter ? [m.charter] : [] }
      if (text.startsWith('select chain_id, guard')) return { rows: m.key ? [m.key] : [] }
      m.writes.push(text)
      return { rows: [] }
    },
  }),
}))
vi.mock('./signing-scope.js', async (original) => ({ ...(await original<typeof import('./signing-scope.js')>()), assertTestnetChain: vi.fn(async () => undefined) }))

describe('charters-reconcile --protocol-proof reads its own evidence', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'charters-'))
    process.env['CHARTERS_DIR'] = dir
    delete process.env['CHARTERS_SESSION_MASTER']
    m.writes = []
    m.charter = { kind: 4, final: true, ended_at: null, expires_at: new Date(NOW.getTime() + 10 * 86_400_000).toISOString() }
    m.key = { chain_id: 97, guard: RANGE, wallet_address: BOUND, session_public_key: null, key_id: null, session_stored: false, expiry: '2027-01-09T23:39:43Z', grant_tx: null, revoke_tx: null, registered: false, status: 'failed', error: ERROR, kind: 4, agent: 'bound', version: 2, last_checked_at: null, updated_at_utc: AT }
  })
  afterEach(() => { delete process.env['CHARTERS_DIR'] })
  const load = async () => { vi.resetModules(); return (await import('../charters-reconcile')).reconcileOne }
  const client = { getChainId: async () => 97, getBlockNumber: async () => 150_770_003n, readContract: vi.fn(async () => false) }
  const held = { assertHeld: vi.fn(async (_step: string) => undefined) }
  const go = async (w: ReturnType<typeof world>, write = true) => (await load())(RANGE, new Set([RANGE]), { protocolProof: true }, write, {
    client: client as never, bound: BOUND, now: NOW, lock: held,
    collectProof: (wallet, charter) => collectProtocolProof(wallet, charter, { readers: w.readers, relay: w.relay as never, keyStore: w.keyStore, now: NOW }),
  })

  it('records once a complete proof; the row is never changed; no signature or call data is kept', async () => {
    const r = await go(world())
    expect(r.outcome).toBe('recorded')
    const text = readFileSync((r as { path: string }).path, 'utf8')
    expect(JSON.parse(text).evidence.protocolProof).toMatchObject({ version: 2, wallet: BOUND, unknowns: [UNKNOWN_CROSS_CHAIN, UNKNOWN_SETUP_CALL] })
    expect(text).not.toContain('abababababab')
    expect(text).not.toContain('dddddddddddd')
    expect(readReconciled(dir)).toEqual([{ charter: RANGE, at: AT, proof: { wallet: BOUND, error: ERROR } }])
    expect(m.writes).toEqual([])
  })

  it.each([
    ['the authorization lookup failing', { auth: 'error' }, /never taken as absent/],
    ['the authorization still applicable', { nonce: 0, pending: 0 }, /can still be applied/],
    ['a status lookup failing', { statusFails: true }, /could not be read completely: the status of request/],
    ['an empty history (the 11 Dec Lattice reading)', { history: [] }, /no request for the wallet/],
  ])('refused with its reason, nothing written: %s', async (_label, o, why) => {
    const r = await go(world(o as never))
    expect(r).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(why) })
    expect(readReconciled(dir)).toEqual([])
    expect(m.writes).toEqual([])
  })

  it('without the readers it is refused; a preview writes nothing and reports what is missing', async () => {
    const reconcileOne = await load()
    expect(await reconcileOne(RANGE, new Set([RANGE]), { protocolProof: true }, true, { client: client as never, bound: BOUND, now: NOW, lock: held })).toMatchObject({ outcome: 'refused', reason: '--protocol-proof needs the chain and relay readers' })
    const lines: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((l: string) => { lines.push(l) })
    const p = await go(world({ history: [] }), false)
    spy.mockRestore()
    expect(p.outcome).toBe('preview')
    expect(lines.join('\n')).toMatch(/proofProblems.*no request for the wallet/)
    expect(readReconciled(dir)).toEqual([])
  })

  it('the SDK names the same testnet relay', async () => {
    const { networkOf } = await import('./sessions')
    expect(networkOf(97).relayUrl).toBe(ALTANA_TESTNET_RELAY)
  })
})
