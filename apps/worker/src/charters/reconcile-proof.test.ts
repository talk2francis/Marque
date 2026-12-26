import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { ALTANA_TESTNET_PROXY, ALTANA_TESTNET_RELAY, parseRecord, protocolProofProblems, readReconciled, type ProtocolProof, type ReconciliationRecord } from './reconcile'

// Offline: the database, chain and relay are stubs; the record files are real (a temporary Charters folder). What is
// tested is that a protocol proof (26 Dec 2026) is read by the command itself, accepted only when complete, refused
// with its reasons otherwise, never combined with Altana's confirmation, and never stores a relay signature.
const RANGE = '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57'
const BOUND = '0x788ab81e9ebeacaa6e9a3fe5db072d0d692eac5d'
const AT = '2026-12-11T12:09:58.123456Z' // the failed row's stamp
const NOW = new Date('2026-12-26T19:00:00.000Z')
const SENT = 1796990987 // 11 Dec 12:09:47 UTC: the rejected request
const DEADLINE = 1796991587 // its signed request's deadline, ten minutes later
const SIG = `0x${'ab'.repeat(65)}`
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

const proof = (over: { chain?: Partial<ProtocolProof['chain']>; relay?: Partial<ProtocolProof['relay']> } = {}): ProtocolProof => ({
  relayCode: 300,
  chain: { block: '150770000', nonce: 0, pendingNonce: 0, code: '0x', keyStoreKeys: 0, ...over.chain },
  relay: {
    url: ALTANA_TESTNET_RELAY, readAt: NOW.toISOString(), answersSha256: 'c'.repeat(64),
    requests: [{ id: `0x${'5e'.repeat(32)}`, status: 300, at: SENT, signed: [{ nonce: '0x0', deadline: DEADLINE }] }],
    authorization: { chainId: 0, nonce: 0, delegate: ALTANA_TESTNET_PROXY, applicable: true }, ...over.relay,
  },
})
const ctx = { error: 'Session grant did not confirm: status=FAILED (relay code 300)', priorUpdatedAt: AT, recordedAt: NOW.toISOString() }
const record = (evidence: ReconciliationRecord['evidence']): ReconciliationRecord => ({
  version: 1, chainId: 97, charter: RANGE, kind: 'range', priorStatus: 'failed', priorUpdatedAt: AT, snapshot: { status: 'failed', error: ctx.error }, evidence, recordedAt: NOW.toISOString(),
})

describe('a protocol proof is accepted only when complete', () => {
  it('a complete proof is accepted on its own, never together with or without a kind of evidence', () => {
    expect(protocolProofProblems(proof(), ctx)).toEqual([])
    expect(parseRecord(record({ protocolProof: proof(), keyStore: null }))).toMatchObject({ charter: RANGE })
    expect(parseRecord(record({ protocolProof: proof(), altanaConfirmation: 'Altana support confirmed it is final', keyStore: null }))).toBeNull()
    expect(parseRecord(record({ keyStore: null }))).toBeNull()
  })

  it.each([
    ['the failed row is not a code 300 failure', proof(), { ...ctx, error: 'relay timeout' }, /code 300/],
    ['a transaction waiting', proof({ chain: { pendingNonce: 1 } }), ctx, /pending nonce/],
    ['code on the wallet', proof({ chain: { code: `0xef0100${ALTANA_TESTNET_PROXY.slice(2)}` } }), ctx, /has code/],
    ['a KeyStore key', proof({ chain: { keyStoreKeys: 1 } }), ctx, /KeyStore key/],
    ['another relay', proof({ relay: { url: 'https://relay.example.invalid' } }), ctx, /relay reading is incomplete/],
    ['readings older than two hours', proof({ relay: { readAt: '2026-12-26T16:00:00.000Z' } }), ctx, /two hours/],
    ['readings newer than the record', proof({ relay: { readAt: '2026-12-26T19:00:01.000Z' } }), ctx, /newer/],
    ['no request at all', proof({ relay: { requests: [] } }), ctx, /no request for the wallet/],
    ['no code 300 request before the failed row', proof({ relay: { requests: [{ id: '0x1', status: 300, at: SENT + 86_400, signed: [{ nonce: '0x0', deadline: DEADLINE + 86_400 }] }] } }), ctx, /precedes the failed row/],
    ['a request still in flight', proof({ relay: { requests: [...proof().relay.requests, { id: '0x2', status: 100, at: SENT, signed: [{ nonce: '0x1', deadline: DEADLINE }] }] } }), ctx, /not terminal/],
    ['a request confirmed', proof({ relay: { requests: [...proof().relay.requests, { id: '0x2', status: 200, at: SENT, signed: [{ nonce: '0x1', deadline: DEADLINE }] }] } }), ctx, /not terminal/],
    ['a request with no signed request', proof({ relay: { requests: [{ id: '0x1', status: 300, at: SENT, signed: [] }] } }), ctx, /carries no signed request/],
    ['a signed request without a deadline', proof({ relay: { requests: [{ id: '0x1', status: 300, at: SENT, signed: [{ nonce: '0x0', deadline: 0 }] }] } }), ctx, /no deadline or one not yet passed/],
    ['a deadline not yet passed', proof({ relay: { requests: [{ id: '0x1', status: 300, at: SENT, signed: [{ nonce: '0x0', deadline: NOW.getTime() / 1000 + 60 }] }] } }), ctx, /not yet passed/],
    ['an authorization to another delegate', proof({ relay: { authorization: { chainId: 0, nonce: 0, delegate: `0x${'9'.repeat(40)}`, applicable: true } } }), ctx, /Altana proxy/],
    ['an authorization for another chain', proof({ relay: { authorization: { chainId: 56, nonce: 0, delegate: ALTANA_TESTNET_PROXY, applicable: false } } }), ctx, /Altana proxy/],
  ])('refused: %s', (_label, p, c, why) => {
    expect(protocolProofProblems(p, c).join('; ')).toMatch(why)
    expect(parseRecord({ ...record({ protocolProof: p, keyStore: null }), snapshot: { status: 'failed', error: c.error } })).toBeNull()
  })

  it('no kept authorization is accepted (the relay may keep none); the SDK names the same testnet relay', async () => {
    expect(protocolProofProblems(proof({ relay: { authorization: null } }), ctx)).toEqual([])
    const { networkOf } = await import('./sessions')
    expect(networkOf(97).relayUrl).toBe(ALTANA_TESTNET_RELAY)
  })
})

describe('charters-reconcile --protocol-proof reads its own evidence', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'charters-'))
    process.env['CHARTERS_DIR'] = dir
    delete process.env['CHARTERS_SESSION_MASTER']
    m.writes = []
    m.charter = { kind: 4, final: true, ended_at: null, expires_at: new Date(NOW.getTime() + 10 * 86_400_000).toISOString() }
    m.key = { chain_id: 97, guard: RANGE, wallet_address: BOUND, session_public_key: null, key_id: null, session_stored: false, expiry: '2027-01-09T23:39:43Z', grant_tx: null, revoke_tx: null, registered: false, status: 'failed', error: ctx.error, kind: 4, agent: 'bound', version: 2, last_checked_at: null, updated_at_utc: AT }
  })
  afterEach(() => { delete process.env['CHARTERS_DIR'] })
  const load = async () => { vi.resetModules(); return (await import('../charters-reconcile')).reconcileOne }
  const sources = (o: { nonce?: number; pending?: number; deadline?: number; history?: boolean } = {}) => {
    const asked: string[] = []
    const client = {
      getChainId: async () => 97, getBlockNumber: async () => 150_770_000n,
      getTransactionCount: vi.fn(async (q: { blockTag?: string }) => (q.blockTag === 'pending' ? (o.pending ?? o.nonce ?? 0) : (o.nonce ?? 0))),
      getCode: vi.fn(async () => undefined),
      readContract: vi.fn(async (q: { functionName: string }) => (q.functionName === 'getKeys' ? [] : false)),
    }
    const relay = vi.fn(async (method: string) => {
      asked.push(method)
      if (method === 'wallet_getAuthorization') return { authorization: { address: ALTANA_TESTNET_PROXY, chainId: '0x0', nonce: '0x0', r: SIG, s: SIG, yParity: 0 }, data: `0x${'dd'.repeat(36)}`, to: `0x${'c'.repeat(40)}` }
      if (method === 'wallet_getCallsHistory') return o.history === false ? [] : [{ id: `0x${'5e'.repeat(32)}`, index: 0, keyHash: SIG, status: 300, timestamp: SENT, transactions: [], capabilities: { quotes: [{ intent: { nonce: '0x0', expiry: `0x${(o.deadline ?? DEADLINE).toString(16)}`, signature: SIG } }] } }]
      if (method === 'wallet_getCallsStatus') return { id: `0x${'5e'.repeat(32)}`, status: 300 }
      throw new Error(`refused ${method}`)
    })
    return { client, relay, asked }
  }
  const held = { assertHeld: vi.fn(async (_step: string) => undefined) }

  it('records once with what it read itself: the chain at one block and the relay through read methods only; no signature is kept', async () => {
    const reconcileOne = await load()
    const s = sources()
    const r = await reconcileOne(RANGE, new Set([RANGE]), { protocolProof: true }, true, { client: s.client as never, bound: BOUND, now: NOW, relay: s.relay as never, lock: held })
    expect(r.outcome).toBe('recorded')
    expect([...new Set(s.asked)].sort()).toEqual(['wallet_getAuthorization', 'wallet_getCallsHistory', 'wallet_getCallsStatus'])
    const text = readFileSync((r as { path: string }).path, 'utf8')
    const saved = JSON.parse(text)
    expect(saved.evidence).not.toHaveProperty('altanaConfirmation')
    expect(saved.evidence.protocolProof).toMatchObject({
      relayCode: 300, chain: { block: '150770000', nonce: 0, pendingNonce: 0, code: '0x', keyStoreKeys: 0 },
      relay: { url: ALTANA_TESTNET_RELAY, requests: [{ status: 300, at: SENT, signed: [{ nonce: '0x0', deadline: DEADLINE }] }], authorization: { chainId: 0, nonce: 0, delegate: ALTANA_TESTNET_PROXY, applicable: true } },
    })
    expect(saved.evidence.protocolProof.relay.answersSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(text).not.toContain('abababababab')
    expect(text).not.toContain('dddddddddddd')
    expect(readReconciled(dir)).toEqual([{ charter: RANGE, at: AT }])
    expect(m.writes).toEqual([]) // no database row changed, deleted or reset
  })

  it.each([
    ['a signed request whose deadline is still ahead', { deadline: Math.floor(NOW.getTime() / 1000) + 3600 }, /not yet passed/],
    ['no request history at the relay', { history: false }, /no request for the wallet/],
    ['a transaction waiting for the wallet', { pending: 1 }, /pending nonce/],
  ])('refused with its reason, nothing written: %s', async (_label, o, why) => {
    const reconcileOne = await load()
    const s = sources(o)
    const r = await reconcileOne(RANGE, new Set([RANGE]), { protocolProof: true }, true, { client: s.client as never, bound: BOUND, now: NOW, relay: s.relay as never, lock: held })
    expect(r).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(why) })
    expect(readReconciled(dir)).toEqual([])
  })

  it('without the relay reader it is refused; a preview writes nothing and reports what is missing', async () => {
    const reconcileOne = await load()
    const s = sources({ history: false })
    expect(await reconcileOne(RANGE, new Set([RANGE]), { protocolProof: true }, true, { client: s.client as never, bound: BOUND, now: NOW, lock: held })).toMatchObject({ outcome: 'refused', reason: '--protocol-proof needs the relay reader' })
    const lines: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((l: string) => { lines.push(l) })
    const p = await reconcileOne(RANGE, new Set([RANGE]), { protocolProof: true }, false, { client: s.client as never, bound: BOUND, now: NOW, relay: s.relay as never })
    spy.mockRestore()
    expect(p.outcome).toBe('preview')
    expect(lines.join('\n')).toMatch(/proofProblems.*no request for the wallet/)
    expect(readReconciled(dir)).toEqual([])
  })
})
