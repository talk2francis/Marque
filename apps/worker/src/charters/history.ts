import { createPublicClient, http, toHex, type Address, type Hex, type Log, type PublicClient, type Transport } from 'viem'
import { bscTestnet } from 'viem/chains'

/**
 * Chain 97 history the public nodes refuse (handover #40, 31 Dec 2026). Public testnet nodes answer eth_getLogs for
 * almost every range, but refuse a range holding a block whose receipts they pruned ("pruned history", or the BNB
 * dataseeds' "limit exceeded"), and refuse every old state read. The operator's own archive endpoint on Server 02
 * serves that history but only in log ranges of at most 5 blocks.
 *
 * So: the public nodes keep reading every range. A refused range is split until the refused blocks are found one by
 * one; each refused block is read from the archive endpoint AND from the BNB dataseeds' block receipts, and the two
 * must agree exactly (same logs, same block hash as the public header, every transaction of the block has a receipt),
 * or the pass throws and the cursor does not move. Old state (the four immutable base facts of a new Charter) is read
 * from the archive endpoint at the creation block. Only on chain 97, only when CHARTERS_ARCHIVE_RPC_97 is set; mainnet
 * and a worker without that setting keep their existing paths unchanged.
 *
 * Trust left: the archive endpoint and the dataseeds are two independent providers; a refused block is accepted only
 * when they agree. The receipts root is not recomputed here.
 */
export interface History {
  /** eth_getLogs only: the public node that serves it (the dataseeds refuse every getLogs, so they are not asked). */
  logs: PublicClient
  archive: PublicClient
  receipts: PublicClient[]
  /** Counts for the status line. */
  stats: { refusedRanges: number; holeBlocks: number; verifiedLogs: number }
}

export const REFUSAL = /pruned|history|limit|exceed|range|too many|10000|413|entity too large/i
export const TRANSIENT_TRIES = 3
const HOLE_TRIES = 2
const PUBLIC_LOGS_97 = 'https://bsc-testnet-rpc.publicnode.com'
const DATASEEDS_97 = ['https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545']

export function historyFor(chainId: number, env: Readonly<Record<string, string | undefined>> = process.env): History | undefined {
  const url = env['CHARTERS_ARCHIVE_RPC_97']?.trim()
  if (chainId !== 97 || !url) return undefined
  if (!/^https:\/\//.test(url)) throw new Error('CHARTERS_ARCHIVE_RPC_97 must be an https URL')
  const mk = (t: Transport) => createPublicClient({ chain: bscTestnet, transport: t }) as PublicClient
  const pub = (u: string) => mk(http(u, { timeout: 20_000, retryCount: 0 }))
  return { logs: pub(PUBLIC_LOGS_97), archive: mk(hiddenUrl(url)), receipts: DATASEEDS_97.map(pub), stats: { refusedRanges: 0, holeBlocks: 0, verifiedLogs: 0 } }
}

/**
 * The archive URL holds the provider's key. viem puts the request URL into its error messages, and the worker writes
 * error text to its status file and log, so every error from this transport is replaced by one that names only the
 * HTTP status or the error class. The original error is dropped, not attached as a cause.
 */
export function hiddenUrl(url: string, inner: Transport = http(url, { timeout: 20_000, retryCount: 0 })): Transport {
  return (args) => {
    const t = inner(args)
    return {
      ...t,
      request: (async (req: Parameters<typeof t.request>[0]) => {
        try { return await t.request(req) } catch (e) { throw new Error(`archive endpoint: ${safeReason(e)}`) }
      }) as typeof t.request,
    }
  }
}
export function safeReason(e: unknown): string {
  const status = (e as { status?: unknown } | null)?.status
  if (typeof status === 'number' && Number.isInteger(status)) return `HTTP ${status}`
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code === 'number' && Number.isInteger(code)) return `RPC error ${code}`
  const name = e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error'
  return name === 'TimeoutError' ? 'timed out' : name
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** One public read: a refusal (deterministic) comes back as 'refused' at once; anything else is retried a bounded number of times, then thrown. */
async function publicLogs(client: PublicClient, address: Address | Address[], from: bigint, to: bigint, pause: number): Promise<Log[] | 'refused'> {
  for (let attempt = 0; ; attempt++) {
    try { return await client.getLogs({ address, fromBlock: from, toBlock: to }) } catch (e) {
      if (REFUSAL.test(msg(e))) return 'refused'
      if (attempt === TRANSIENT_TRIES - 1) throw e
      await sleep(pause * (attempt + 1))
    }
  }
}

type Norm = { tx: string; index: number; address: string; topics: string; data: string; block: string }
const norm = (l: { transactionHash?: string | null; logIndex?: number | string | null; address: string; topics: readonly string[]; data: string; blockHash?: string | null }): Norm => ({
  tx: String(l.transactionHash).toLowerCase(), index: Number(l.logIndex), address: l.address.toLowerCase(),
  topics: l.topics.map((t) => t.toLowerCase()).join(','), data: l.data.toLowerCase(), block: String(l.blockHash).toLowerCase(),
})
type Receipt = { transactionHash: string; logs: Array<Parameters<typeof norm>[0]> }
const key = (n: Norm) => `${n.tx}:${n.index}`
const same = (a: Norm[], b: Norm[]) => a.length === b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]))

/** A block the public nodes refuse: archive logs, checked against dataseed block receipts and the public header. */
async function holeBlock(client: PublicClient, h: History, address: Address | Address[], n: bigint): Promise<Log[]> {
  const want = new Set((Array.isArray(address) ? address : [address]).map((a) => a.toLowerCase()))
  const header = await client.getBlock({ blockNumber: n })
  let last: unknown = null
  for (let attempt = 0; attempt < HOLE_TRIES; attempt++) {
    try {
      const logs = await h.archive.getLogs({ address, fromBlock: n, toBlock: n })
      const txs = header.transactions as readonly (Hex | { hash: Hex })[]
      const hashes = txs.map((t) => (typeof t === 'string' ? t : t.hash))
      let receipts = null as Receipt[] | null
      for (const r of h.receipts) {
        try { receipts = await r.request({ method: 'eth_getBlockReceipts' as never, params: [toHex(n)] as never }) as Receipt[] | null; if (receipts) break } catch (e) { last = e }
        try { // a node without eth_getBlockReceipts: one receipt per transaction of the header
          receipts = []
          for (const t of hashes) {
            const one = await r.request({ method: 'eth_getTransactionReceipt' as never, params: [t] as never }) as Receipt | null
            if (!one) throw new Error(`no receipt for a transaction of block ${n}`)
            receipts.push(one)
          }
          break
        } catch (e) { last = e; receipts = null }
      }
      if (!receipts) throw new Error(`block ${n}: no dataseed returned its receipts${last ? ` (${msg(last).split('\n')[0]})` : ''}`)
      const txSet = new Set(hashes.map((t) => t.toLowerCase()))
      if (receipts.length !== txs.length || !receipts.every((r) => txSet.has(r.transactionHash.toLowerCase()))) throw new Error(`block ${n}: the receipts do not cover every transaction of the block`)
      const fromArchive = logs.map(norm).sort((a, b) => a.index - b.index)
      const fromReceipts = receipts.flatMap((r) => r.logs).map(norm).filter((l) => want.has(l.address)).sort((a, b) => a.index - b.index)
      const hash = header.hash!.toLowerCase()
      if (![...fromArchive, ...fromReceipts].every((l) => l.block === hash)) throw new Error(`block ${n}: a log names another block hash than the public header`)
      if (!same(fromArchive, fromReceipts)) throw new Error(`block ${n}: the archive endpoint and the dataseed receipts disagree (${fromArchive.length} and ${fromReceipts.length} logs)`)
      if (new Set(fromArchive.map(key)).size !== fromArchive.length) throw new Error(`block ${n}: duplicate logs`)
      h.stats.holeBlocks += 1; h.stats.verifiedLogs += logs.length
      return logs
    } catch (e) { last = e; if (/disagree|another block hash|do not cover|duplicate/.test(msg(e))) throw e; await sleep(1000 * (attempt + 1)) }
  }
  throw new Error(`block ${n}: refused by the public nodes and not served by the archive endpoint (${msg(last).split('\n')[0]})`)
}

/**
 * Every log of `address` in [from, to], never skipping a block: the public answer where there is one, a split where a
 * range is refused, and a verified archive read for each block the public nodes refuse on its own.
 */
export async function historyLogs(client: PublicClient, h: History, address: Address | Address[], from: bigint, to: bigint, pause = 1500): Promise<Log[]> {
  if (to < from) return []
  const r = await publicLogs(h.logs, address, from, to, pause)
  if (r !== 'refused') return r
  h.stats.refusedRanges += 1
  if (from === to) return holeBlock(client, h, address, from)
  const mid = from + (to - from) / 2n
  return [...await historyLogs(client, h, address, from, mid, pause), ...await historyLogs(client, h, address, mid + 1n, to, pause)]
}

/** The client that reads state at an old block on chain 97: the archive endpoint when configured. */
export const stateClient = (client: PublicClient, h: History | undefined): PublicClient => h?.archive ?? client

