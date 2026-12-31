import { describe, expect, it } from 'vitest'
import type { PublicClient } from 'viem'
import { createPublicClient, custom, http } from 'viem'
import { bscTestnet } from 'viem/chains'
import { hiddenUrl, historyFor, historyLogs, type History } from './history'

// The 18 blocks the public testnet nodes refuse for the v1 factory's log filter (measured 30 Dec 2026, handover #31
// fixtures/charters-index-history-2026-12-30.txt). The mocks below behave as measured on 30 and 31 Dec: the public
// fallback refuses any range holding one ("pruned history" / "limit exceeded"); the archive endpoint answers ranges
// of at most 5 blocks and refuses larger ones with HTTP 413; the dataseeds return block receipts.
const HOLES = [148014000n, 148032614n, 148244341n, 148284180n, 148388816n, 148433294n, 148603371n, 148631739n, 148752957n,
  148775232n, 148780073n, 148793647n, 148801235n, 148811924n, 148826567n, 149127747n, 150322055n, 151325681n]
const FACTORY = '0xaf53e33562b8894314b65f40eb8d199525a6358d'
const OTHER = '0x1111111111111111111111111111111111111111'
const hash = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`
const tx = (n: bigint, i: number) => `0x${(n * 1000n + BigInt(i)).toString(16).padStart(64, 'a')}`

type L = { address: string; topics: string[]; data: string; blockNumber: bigint; blockHash: string; transactionHash: string; logIndex: number }
function chain(opts: { perTx?: boolean; logsAt?: bigint[]; archiveLie?: bigint; receiptsShort?: bigint; wrongHash?: bigint; noArchive?: boolean; transient?: number } = {}) {
  // Each block has 2 transactions; a block in logsAt has one factory log and one unrelated log.
  const logsOf = (n: bigint): L[] => (opts.logsAt ?? []).includes(n)
    ? [{ address: FACTORY, topics: [hash(7n)], data: '0x01', blockNumber: n, blockHash: hash(n), transactionHash: tx(n, 0), logIndex: 0 },
       { address: OTHER, topics: [hash(8n)], data: '0x02', blockNumber: n, blockHash: hash(n), transactionHash: tx(n, 1), logIndex: 1 }]
    : []
  const calls = { public: 0, archive: [] as bigint[], receipts: [] as bigint[] }
  let transient = opts.transient ?? 0
  const pick = (from: bigint, to: bigint, want: Set<string>) => {
    const out: L[] = []
    for (const n of [...new Set([...(opts.logsAt ?? []), ...HOLES])]) if (n >= from && n <= to) out.push(...logsOf(n).filter((l) => want.has(l.address)))
    return out
  }
  const wantOf = (a: string | string[]) => new Set((Array.isArray(a) ? a : [a]).map((x) => x.toLowerCase()))
  const pub = {
    getLogs: async ({ address, fromBlock, toBlock }: { address: string | string[]; fromBlock: bigint; toBlock: bigint }) => {
      calls.public += 1
      if (transient > 0) { transient -= 1; throw new Error('The request took too long to respond.') }
      if (HOLES.some((h) => h >= fromBlock && h <= toBlock)) throw new Error('pruned history unavailable; limit exceeded')
      return pick(fromBlock, toBlock, wantOf(address))
    },
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ hash: blockNumber === opts.wrongHash ? hash(1n) : hash(blockNumber), transactions: [tx(blockNumber, 0), tx(blockNumber, 1)] }),
  } as unknown as PublicClient
  const archive = {
    getLogs: async ({ address, fromBlock, toBlock }: { address: string | string[]; fromBlock: bigint; toBlock: bigint }) => {
      if (opts.noArchive) throw new Error('HTTP request failed. Status: 503')
      if (toBlock - fromBlock + 1n > 5n) throw new Error('HTTP request failed. Status: 413')
      calls.archive.push(fromBlock)
      const r = pick(fromBlock, toBlock, wantOf(address))
      return fromBlock === opts.archiveLie ? r.map((l) => ({ ...l, data: '0xff' })) : r
    },
  } as unknown as PublicClient
  const receipts = {
    request: async ({ method, params }: { method: string; params: [string] }) => {
      if (method === 'eth_getTransactionReceipt' || opts.perTx) {
        if (method !== 'eth_getTransactionReceipt') throw new Error('the method eth_getBlockReceipts does not exist')
        const n = BigInt(`0x${params[0].slice(2).replace(/^a+/, '') || '0'}`) / 1000n
        calls.receipts.push(n)
        const i = Number(BigInt(`0x${params[0].slice(2).replace(/^a+/, '') || '0'}`) % 1000n)
        return { transactionHash: params[0], logs: logsOf(n).filter((l) => l.transactionHash === params[0]), _i: i }
      }
      const n = BigInt(params[0]); calls.receipts.push(n)
      const all = logsOf(n)
      const rs = [0, 1].map((i) => ({ transactionHash: tx(n, i), logs: all.filter((l) => l.transactionHash === tx(n, i)) }))
      return n === opts.receiptsShort ? rs.slice(0, 1) : rs
    },
  } as unknown as PublicClient
  const h: History = { logs: pub, archive, receipts: [receipts], stats: { refusedRanges: 0, holeBlocks: 0, verifiedLogs: 0 } }
  return { pub, h, calls }
}

describe('chain 97 history the public nodes refuse', () => {
  it('reads the real v1 chunk holding the first hole: public answers around it, the hole block alone from the archive, verified', async () => {
    const { pub, h, calls } = chain({ logsAt: [148013000n, 148014000n, 148014300n] })
    const logs = await historyLogs(pub, h, FACTORY, 148012356n, 148014355n, 0)
    expect(logs.map((l) => l.blockNumber)).toEqual([148013000n, 148014000n, 148014300n])
    expect(calls.archive).toEqual([148014000n])
    expect(calls.receipts).toEqual([148014000n])
    expect(h.stats).toMatchObject({ holeBlocks: 1, verifiedLogs: 1 })
  })

  it('walks the whole 11 Dec to 31 Dec span in the indexer\'s 2,000-block chunks: exactly the 18 holes go to the archive', async () => {
    const { pub, h, calls } = chain({ logsAt: HOLES.filter((_, i) => i % 3 === 0) })
    let n = 0
    for (let from = 147868356n; from <= 151330000n; from += 2000n) n += (await historyLogs(pub, h, FACTORY, from, from + 1999n, 0)).length
    expect(calls.archive).toEqual(HOLES)
    expect(n).toBe(6)
    expect(h.stats.holeBlocks).toBe(18)
  })

  it('a dataseed without eth_getBlockReceipts is checked one receipt per transaction', async () => {
    const { pub, h, calls } = chain({ logsAt: [148014000n], perTx: true })
    expect((await historyLogs(pub, h, FACTORY, 148013000n, 148014999n, 0)).length).toBe(1)
    expect(calls.receipts).toEqual([148014000n, 148014000n])
  })

  it('fails closed when the archive endpoint and the dataseed receipts disagree', async () => {
    const { pub, h } = chain({ logsAt: [148014000n], archiveLie: 148014000n })
    await expect(historyLogs(pub, h, FACTORY, 148013000n, 148014999n, 0)).rejects.toThrow(/disagree/)
  })

  it('fails closed when the receipts do not cover every transaction of the block', async () => {
    const { pub, h } = chain({ receiptsShort: 148014000n })
    await expect(historyLogs(pub, h, FACTORY, 148013000n, 148014999n, 0)).rejects.toThrow(/do not cover/)
  })

  it('fails closed when a log names another block hash than the public header', async () => {
    const { pub, h } = chain({ logsAt: [148014000n], wrongHash: 148014000n })
    await expect(historyLogs(pub, h, FACTORY, 148013000n, 148014999n, 0)).rejects.toThrow(/another block hash/)
  })

  it('fails closed when the archive endpoint does not serve a refused block (bounded retries)', async () => {
    const { pub, h } = chain({ noArchive: true })
    await expect(historyLogs(pub, h, FACTORY, 148013000n, 148014999n, 0)).rejects.toThrow(/not served by the archive/)
  })

  it('retries a transient public error a bounded number of times, then throws', async () => {
    const ok = chain({ transient: 2 })
    expect(await historyLogs(ok.pub, ok.h, FACTORY, 148000000n, 148001999n, 0)).toEqual([])
    const bad = chain({ transient: 3 })
    await expect(historyLogs(bad.pub, bad.h, FACTORY, 148000000n, 148001999n, 0)).rejects.toThrow(/too long/)
  })

  it('a range with no hole never touches the archive', async () => {
    const { pub, h, calls } = chain({ logsAt: [148500000n] })
    expect((await historyLogs(pub, h, FACTORY, 148499000n, 148500999n, 0)).length).toBe(1)
    expect(calls.archive).toEqual([])
  })

  it('exists only on chain 97 with CHARTERS_ARCHIVE_RPC_97 set, and only for an https URL', () => {
    expect(historyFor(56, { CHARTERS_ARCHIVE_RPC_97: 'https://archive.example' })).toBeUndefined()
    expect(historyFor(97, {})).toBeUndefined()
    expect(() => historyFor(97, { CHARTERS_ARCHIVE_RPC_97: 'http://archive.example' })).toThrow(/https/)
    expect(historyFor(97, { CHARTERS_ARCHIVE_RPC_97: 'https://archive.example' })?.receipts.length).toBe(2)
  })

  it('never lets the archive URL (it holds the provider key) into an error message', async () => {
    const secret = 'https://archive.example/SECRETKEY123/'
    const errs = [
      Object.assign(new Error(`HTTP request failed.\n\nStatus: 413\nURL: ${secret}`), { status: 413 }),
      Object.assign(new Error(`The request took too long to respond.\n\nURL: ${secret}`), { name: 'TimeoutError' }),
      Object.assign(new Error(`execution reverted\nURL: ${secret}`), { code: -32000 }),
      new Error(`fetch failed ${secret}`),
    ]
    for (const err of errs) {
      const c = createPublicClient({ chain: bscTestnet, transport: hiddenUrl(secret, custom({ request: async () => { throw err } }, { retryCount: 0 })) })
      const e = await c.getLogs({ fromBlock: 1n, toBlock: 1n }).catch((x: unknown) => x)
      const text = `${(e as Error).message} ${JSON.stringify(e, Object.getOwnPropertyNames(e as object))} ${String((e as Error).stack)}`
      expect(text).not.toContain('SECRETKEY123')
      expect((e as Error).message).toMatch(/^archive endpoint: [A-Za-z0-9 -]{1,40}$/)
    }
    // A real http transport to an unreachable host: still no URL in the message.
    const c = createPublicClient({ chain: bscTestnet, transport: hiddenUrl('https://127.0.0.1:1/SECRETKEY123/', http('https://127.0.0.1:1/SECRETKEY123/', { retryCount: 0, timeout: 2000 })) })
    const e = await c.getBlockNumber().catch((x: unknown) => x) as Error
    expect(`${e.message} ${String(e.stack)} ${JSON.stringify(e, Object.getOwnPropertyNames(e))}`).not.toContain('SECRETKEY123')
  })
})
