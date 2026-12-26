import { createHash } from 'node:crypto'
import { parseAbi, toFunctionSelector, type Address, type PublicClient } from 'viem'

/**
 * Protocol-level proof that an earlier failed Range Keeper grant is final (orchestrator, 26 Dec 2026), the alternative
 * to Altana's written confirmation. Revised the same day after review: it fails closed. Every answer it relies on is
 * read by the command itself, validated field by field, and a missing, partial, malformed or inconsistent answer
 * refuses the proof; it is never read as "nothing there". What cannot be established is kept, word for word, in
 * `unknowns` and never dropped.
 *
 * Two different things were signed on 11 Dec (SDK 0.9.0 with porto 0.2.37), and the proof treats them separately:
 *   - the wallet set-up: an EIP-7702 authorization (chain id and the wallet's transaction nonce only, no deadline) plus
 *     a pre-call registering the wallet's own admin key (porto's PreCall has no expiry; its nonce may skip the check or
 *     use the cross-chain sequence 0xc1d0). The relay may keep it. It can be applied wherever the wallet's nonce still
 *     equals its nonce. The proof requires that it cannot be applied on chain 97, read at a pinned block; on any other
 *     chain it stays an unknown;
 *   - the grant requests (intents): chain 97 typed data, the account's intent nonce and a deadline (expiry, seconds)
 *     the orchestrator checks against the block's time. The proof requires the relay's complete request history, every
 *     request final, every deadline passed by the pinned block's own timestamp, none cross-chain, and at least one
 *     request that is this row's attempt: status 300, signed for this Charter's act(), timed with the failed row.
 *
 * Semantics of "no kept authorization": porto 0.2.37's `wallet_getAuthorization` schema has a success answer only; the
 * relay's answer when it keeps none is not documented. An error or a malformed answer is therefore recorded as
 * `unknown`, never as absent, and refuses the proof.
 */
export const ALTANA_TESTNET_RELAY = 'https://testnet-relay.altana.network'
/** The account proxy the testnet relay's EIP-7702 authorizations delegate to (relay capabilities, 11 Dec). */
export const ALTANA_TESTNET_PROXY = '0x4f4dde38da9f8abbb96c48ca520b992d4badc3d6'
/** How old the readings may be when the record is written (the command reads them just before). */
export const PROOF_MAX_AGE_MS = 10 * 60 * 1000
/** The host clock and the pinned block's timestamp must agree to within this. */
export const CLOCK_AGREEMENT_MS = 10 * 60 * 1000
/** History is read oldest first from index 0 in one page; a full page is refused (it may continue). */
export const HISTORY_PAGE = 100
/** The row's attempt: a status 300 request no earlier than this before the failed row's updated_at ... */
export const ATTEMPT_BEFORE_S = 60 * 60
/** ... and no later than this after it (the relay's and the database's clocks). */
export const ATTEMPT_SKEW_S = 5 * 60
/** Blocks behind the head the chain is pinned at, so that both readers have the block. */
export const PIN_DEPTH = 3n
/** A deadline is a UNIX time in seconds: outside this range it is in another unit or not a time. */
export const DEADLINE_MIN_S = 1_600_000_000
export const DEADLINE_MAX_S = 9_999_999_999
/** porto: an intent nonce whose upper 16 bits are 0xc1d0 is signed without the chain id (cross-chain). */
export const MULTICHAIN_PREFIX = 0xc1d0n
export const ACT_SELECTOR = toFunctionSelector('act()')

export const UNKNOWN_CROSS_CHAIN = 'the kept authorization names chain id 0: it can be applied on any chain where the wallet nonce equals its nonce; only chain 97 is read'
export const UNKNOWN_SETUP_CALL = 'the contents of the kept set-up call are not decoded: only its delegate, chain id and nonce are checked'

export interface ProofRequest {
  id: string
  index: number
  status: number
  /** The relay's timestamp for the request, UNIX seconds. */
  at: number
  keyHash: string
  /** Signed for this Charter's act() (its address and the act() selector in the intent's execution data). */
  forCharter: boolean
  signed: Array<{ chainId: number; eoa: string; nonce: string; multichain: boolean; deadline: number; orchestrator: string }>
}
export type ProofAuthorization =
  | { state: 'kept'; chainId: number; nonce: number; delegate: string; applicableOn97: boolean }
  | { state: 'unknown'; reason: string }

export interface ProtocolProof {
  version: 2
  relayCode: 300
  wallet: string
  /** Read at one pinned block by two independent readers, which agreed on every value. */
  chain: { block: string; blockHash: string; blockTime: number; readers: 2; nonce: number; pendingNonce: number; code: string; keyStoreKeys: number }
  relay: {
    url: string
    readAt: string
    /** sha256 of the relay's exact, complete answers (they hold signatures and are not kept). */
    answersSha256: string
    history: { page: number; returned: number; tailEmpty: boolean }
    requests: ProofRequest[]
    authorization: ProofAuthorization
  }
  unknowns: string[]
}

/** A read method of the Altana testnet relay (JSON-RPC): its result, or a throw for an error or no answer. */
export type RelayRead = (method: 'wallet_getCallsHistory' | 'wallet_getCallsStatus' | 'wallet_getAuthorization', params: unknown[]) => Promise<unknown>
export type ChainReader = Pick<PublicClient, 'getBlockNumber' | 'getBlock' | 'getTransactionCount' | 'getCode' | 'readContract'>
export interface ProofSources { readers: readonly [ChainReader, ChainReader]; relay: RelayRead; keyStore: Address; now?: Date }

/** A proof could not be read completely: the reason; the proof is refused, never filled in. */
export class ProofUnavailable extends Error {}

const keyStoreAbi = parseAbi(['function getKeys(address user) view returns (bytes32[])'])
const HEX32 = /^0x[0-9a-f]{64}$/
const ADDR = /^0x[0-9a-f]{40}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/
const int = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const short = (id: string) => String(id).slice(0, 12)

/** A relay quantity: a JSON number, or a hex or decimal string; anything else is null (malformed). */
function quantity(v: unknown): bigint | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null
  if (typeof v !== 'string' || !/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(v)) return null
  return BigInt(v)
}
const small = (v: unknown): number | null => { const q = quantity(v); return q !== null && q <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(q) : null }
const lowerHex = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v.toLowerCase()) ? v.toLowerCase() : null)

/** Reads, never takes on trust, everything a protocol proof states; throws ProofUnavailable for any gap. */
export async function collectProtocolProof(wallet: string, charter: string, s: ProofSources): Promise<ProtocolProof> {
  const address = wallet.toLowerCase() as Address
  const unavailable = (why: string): never => { throw new ProofUnavailable(why) }
  const [a, b] = s.readers
  if (!a || !b || a === b) unavailable('two independent chain readers are needed')

  // The chain, pinned: both readers at the same block, which must have the same hash, and agree on every value.
  const head = await a.getBlockNumber()
  const block = head - PIN_DEPTH
  const readAt = async (r: ChainReader) => {
    const blk = await r.getBlock({ blockNumber: block })
    return {
      hash: String(blk.hash).toLowerCase(), time: Number(blk.timestamp),
      nonce: await r.getTransactionCount({ address, blockNumber: block }),
      pending: await r.getTransactionCount({ address, blockTag: 'pending' }),
      code: String((await r.getCode({ address, blockNumber: block })) ?? '0x').toLowerCase(),
      keys: ((await r.readContract({ address: s.keyStore, abi: keyStoreAbi, functionName: 'getKeys', args: [address], blockNumber: block })) as readonly unknown[]).length,
    }
  }
  const [x, y] = await Promise.all([readAt(a), readAt(b)]).catch((e: unknown) => unavailable(`the chain could not be read at block ${block} by both readers (${e instanceof Error ? e.message.slice(0, 80) : 'error'})`))
  for (const k of ['hash', 'time', 'nonce', 'pending', 'code', 'keys'] as const) if (x[k] !== y[k]) unavailable(`the two chain readers disagree on ${k} at block ${block}`)
  if (!HEX32.test(x.hash) || !int(x.time)) unavailable(`block ${block} has no valid hash or timestamp`)

  // The relay: the kept authorization (or why it is unknown), the complete history, and each request's own status.
  const readAtIso = (s.now ?? new Date()).toISOString()
  let authAnswer: unknown = null
  let authorization: ProofAuthorization
  try {
    authAnswer = await s.relay('wallet_getAuthorization', [{ address }])
    const g = authAnswer as { authorization?: Record<string, unknown>; data?: unknown; to?: unknown } | null
    const au = g?.authorization
    const chainId = small(au?.['chainId']), nonce = small(au?.['nonce']), delegate = lowerHex(au?.['address'], ADDR)
    if (!au || chainId === null || nonce === null || delegate === null || lowerHex(g?.to, ADDR) === null || typeof g?.data !== 'string' || !/^0x[0-9a-fA-F]*$/.test(g.data)) {
      authorization = { state: 'unknown', reason: 'the relay\'s answer is not a complete authorization' }
    } else authorization = { state: 'kept', chainId, nonce, delegate, applicableOn97: x.code === '0x' && x.nonce === nonce }
  } catch (e) {
    authorization = { state: 'unknown', reason: `the relay answered an error (${e instanceof Error ? e.message.slice(0, 60) : 'error'}); absence is never inferred from it` }
  }
  const history = await s.relay('wallet_getCallsHistory', [{ address, index: 0, limit: HISTORY_PAGE, sort: 'asc' }]).catch(() => unavailable('the relay\'s request history could not be read'))
  if (!Array.isArray(history)) unavailable('the relay\'s request history is not a list')
  const entries = history as unknown[]
  const tail = await s.relay('wallet_getCallsHistory', [{ address, index: entries.length, limit: 1, sort: 'asc' }]).catch(() => unavailable('the end of the relay\'s request history could not be read'))
  if (!Array.isArray(tail)) unavailable('the end of the relay\'s request history is not a list')
  const charterHex = charter.toLowerCase().replace(/^0x/, ''), actHex = ACT_SELECTOR.slice(2)
  const statuses: unknown[] = []
  const requests: ProofRequest[] = []
  for (const [i, raw] of entries.entries()) {
    const e = raw as Record<string, unknown> | null
    const id = lowerHex(e?.['id'], HEX32), index = e?.['index'], status = e?.['status'], at = e?.['timestamp'], keyHash = lowerHex(e?.['keyHash'], HEX32)
    const quotes = (e?.['capabilities'] as { quotes?: unknown } | undefined)?.quotes
    if (!e || id === null || !int(index) || !int(status) || !int(at) || keyHash === null || !Array.isArray(e['transactions']) || !Array.isArray(quotes)) unavailable(`history entry ${i} is incomplete or malformed`)
    const answer = await s.relay('wallet_getCallsStatus', [id]).catch(() => unavailable(`the status of request ${short(id!)} could not be read`))
    statuses.push(answer)
    const st = (answer as { id?: unknown; status?: unknown } | null)
    if (lowerHex(st?.id, HEX32) !== id || !int(st?.status)) unavailable(`the status answer for request ${short(id!)} is malformed`)
    if (st!.status !== status) unavailable(`the relay's history and status answers disagree for request ${short(id!)}`)
    let forCharter = false
    const signed = (quotes as unknown[]).map((rq, j) => {
      const q = rq as { chainId?: unknown; orchestrator?: unknown; intent?: Record<string, unknown> } | null
      const chainId = small(q?.chainId), orchestrator = lowerHex(q?.orchestrator, ADDR), eoa = lowerHex(q?.intent?.['eoa'], ADDR)
      const nonce = quantity(q?.intent?.['nonce']), expiry = quantity(q?.intent?.['expiry']), data = q?.intent?.['executionData']
      if (chainId === null || orchestrator === null || eoa === null || nonce === null || expiry === null || typeof data !== 'string' || !/^0x[0-9a-fA-F]*$/.test(data)) unavailable(`signed request ${j} of ${short(id!)} is incomplete or malformed`)
      const d = (data as string).toLowerCase()
      if (d.includes(charterHex) && d.includes(actHex)) forCharter = true
      return { chainId: chainId!, eoa: eoa!, nonce: `0x${nonce!.toString(16)}`, multichain: nonce! >> 240n === MULTICHAIN_PREFIX, deadline: expiry! <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(expiry) : -1, orchestrator: orchestrator! }
    })
    requests.push({ id: id!, index: index as number, status: status as number, at: at as number, keyHash: keyHash!, forCharter, signed })
  }
  const unknowns: string[] = []
  if (authorization.state === 'kept' && authorization.chainId === 0) unknowns.push(UNKNOWN_CROSS_CHAIN)
  if (authorization.state === 'kept') unknowns.push(UNKNOWN_SETUP_CALL)
  return {
    version: 2, relayCode: 300, wallet: address,
    chain: { block: block.toString(), blockHash: x.hash, blockTime: x.time, readers: 2, nonce: x.nonce, pendingNonce: x.pending, code: x.code, keyStoreKeys: x.keys },
    relay: {
      url: ALTANA_TESTNET_RELAY, readAt: readAtIso,
      answersSha256: createHash('sha256').update(JSON.stringify({ authAnswer, history, tail, statuses })).digest('hex'),
      history: { page: HISTORY_PAGE, returned: entries.length, tailEmpty: (tail as unknown[]).length === 0 },
      requests, authorization,
    },
    unknowns,
  }
}

/** Why a protocol proof does not establish that the failed row's attempt is final; empty when it does. */
export function protocolProofProblems(p: ProtocolProof | undefined, ctx: { error: unknown; charter: string; wallet: string; priorUpdatedAt: string; recordedAt: string }): string[] {
  if (!p || typeof p !== 'object' || p.version !== 2) return ['no complete protocol proof (version 2)']
  const out: string[] = []
  if (p.relayCode !== 300 || typeof ctx.error !== 'string' || !/\brelay code 300\b/.test(ctx.error)) out.push('the failed row does not record the relay\'s code 300')
  if (String(p.wallet).toLowerCase() !== ctx.wallet.toLowerCase()) out.push('the proof is for another wallet')
  const c = p.chain
  const chainOk = !!c && /^\d+$/.test(String(c.block)) && HEX32.test(String(c.blockHash)) && int(c.blockTime) && c.readers === 2 && int(c.nonce) && int(c.pendingNonce) && int(c.keyStoreKeys) && typeof c.code === 'string'
  if (!chainOk) out.push('the chain reading is incomplete or not corroborated by two readers')
  else {
    if (c.pendingNonce !== c.nonce) out.push('the wallet has a transaction waiting (pending nonce differs)')
    if (c.code !== '0x') out.push('the wallet has code on chain 97 (a delegation or a contract)')
    if (c.keyStoreKeys !== 0) out.push('the wallet has a KeyStore key')
  }
  const r = p.relay
  if (!r || r.url !== ALTANA_TESTNET_RELAY || typeof r.readAt !== 'string' || !ISO.test(r.readAt) || !/^[0-9a-f]{64}$/.test(String(r.answersSha256)) || !Array.isArray(r.requests) || !r.history || !r.authorization) {
    out.push('the relay reading is incomplete')
    return out
  }
  const read = Date.parse(r.readAt), recorded = Date.parse(ctx.recordedAt), prior = Date.parse(ctx.priorUpdatedAt) / 1000
  if (!(read <= recorded && recorded - read <= PROOF_MAX_AGE_MS)) out.push('the readings are more than ten minutes older than the record, or newer than it')
  if (chainOk && Math.abs(read - c.blockTime * 1000) > CLOCK_AGREEMENT_MS) out.push('the host clock and the pinned block\'s time disagree by more than ten minutes')

  // The history is complete: one page from index 0, not full, every index in order, and nothing after it.
  const h = r.history
  if (h.page !== HISTORY_PAGE || h.returned !== r.requests.length || h.returned >= h.page || h.tailEmpty !== true) out.push('the relay\'s request history is not shown complete (a full page, or more after it)')
  if (r.requests.some((q, i) => q.index !== i)) out.push('the relay\'s request history has a gap or is out of order')
  if (new Set(r.requests.map((q) => q.id)).size !== r.requests.length) out.push('the relay\'s request history repeats a request')
  if (!r.requests.length) out.push('the relay reports no request for the wallet, so the failed attempt cannot be matched to a request and no deadline can be shown')

  // This row's attempt: a status 300 request for this Charter's act(), timed with the failed row.
  const attempt = r.requests.filter((q) => q.status === 300 && q.forCharter === true && int(q.at) && q.at >= prior - ATTEMPT_BEFORE_S && q.at <= prior + ATTEMPT_SKEW_S)
  if (r.requests.length && !attempt.length) out.push('no request with status 300, signed for this Charter\'s act() and timed with the failed row, is in the history: an unrelated earlier 300 does not count')

  // Every request, the attempt's or not, is final and can no longer execute on chain 97 by the chain's own clock.
  for (const q of r.requests) {
    const id = short(q.id)
    if (!HEX32.test(String(q.id)) || !HEX32.test(String(q.keyHash)) || !int(q.at)) out.push(`request ${id} is malformed`)
    if (!(int(q.status) && q.status >= 300 && q.status < 700)) out.push(`request ${id} is not final (status ${String(q.status)}): in flight or confirmed`)
    if (!Array.isArray(q.signed) || !q.signed.length) { out.push(`request ${id} carries no signed request`); continue }
    for (const i of q.signed) {
      if (i.chainId !== 97) out.push(`a signed request of ${id} is for chain ${String(i.chainId)}, not 97`)
      if (String(i.eoa).toLowerCase() !== ctx.wallet.toLowerCase()) out.push(`a signed request of ${id} is for another account`)
      if (typeof i.nonce !== 'string' || !/^0x[0-9a-f]+$/.test(i.nonce) || i.multichain !== (BigInt(i.nonce || '0x0') >> 240n === MULTICHAIN_PREFIX)) out.push(`a signed request of ${id} has a malformed nonce`)
      else if (i.multichain) out.push(`a signed request of ${id} is cross-chain (nonce sequence 0xc1d0): its chain scope is not 97 alone`)
      if (!(int(i.deadline) && i.deadline >= DEADLINE_MIN_S && i.deadline <= DEADLINE_MAX_S)) out.push(`a signed request of ${id} has no deadline in seconds`)
      else if (!(chainOk && i.deadline < c.blockTime && i.deadline * 1000 < read)) out.push(`a signed request of ${id} has a deadline not yet passed by the chain's time at the pinned block`)
    }
  }

  // The wallet set-up the relay may keep: known, the Altana proxy, and not applicable on chain 97 at the pinned block.
  const a = r.authorization
  if (a.state !== 'kept') out.push(`the relay's kept authorization is unknown (${a.state === 'unknown' ? a.reason : 'no state'}): it is never taken as absent`)
  else {
    if (!(a.chainId === 0 || a.chainId === 97) || !int(a.nonce) || String(a.delegate).toLowerCase() !== ALTANA_TESTNET_PROXY) out.push('the kept authorization is not the Altana proxy\'s on chain 0 or 97')
    const applicable = chainOk && c.code === '0x' && c.nonce === a.nonce
    if (a.applicableOn97 !== applicable) out.push('the kept authorization\'s recorded applicability does not follow from the chain reading')
    if (applicable || !chainOk) out.push('the kept authorization (no deadline) can still be applied on chain 97: the wallet nonce equals its nonce')
    else if (chainOk && c.nonce < a.nonce) out.push('the kept authorization would become applicable on chain 97 when the wallet reaches its nonce')
  }

  // Unknowns are kept, never dropped.
  const unknowns = Array.isArray(p.unknowns) ? p.unknowns : null
  const needed = a.state === 'kept' ? [...(a.chainId === 0 ? [UNKNOWN_CROSS_CHAIN] : []), UNKNOWN_SETUP_CALL] : []
  if (!unknowns || needed.some((u) => !unknowns.includes(u))) out.push('the proof does not keep what it could not establish (unknowns)')
  return out
}

/** The relay's read methods over HTTP JSON-RPC: a result, or a throw for an HTTP error, an RPC error or no result. */
export function relayReader(url: string): RelayRead {
  return async (method, params) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    const j = (await res.json()) as { result?: unknown; error?: { code?: unknown } }
    if (!res.ok || j.error || j.result === undefined) throw new Error(`the relay refused ${method} (${String(j.error?.code ?? res.status)})`)
    return j.result
  }
}

/** The first two endpoints with different host names: the two independent chain readers. */
export function twoHosts(urls: readonly string[]): [string, string] {
  const first = urls[0]
  const second = urls.find((u) => first !== undefined && new URL(u).hostname !== new URL(first).hostname)
  if (!first || !second) throw new Error('a protocol proof needs two Testnet RPC endpoints on different hosts')
  return [first, second]
}
