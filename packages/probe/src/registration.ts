import { createHash } from 'node:crypto'
import { safeFetch } from './safe-fetch.js'

const IPFS_GATEWAY = 'https://ipfs.filebase.io/ipfs/'
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

const varint = (value: number): Buffer => {
  const out: number[] = []
  let n = value
  do { out.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7 } while (n)
  return Buffer.from(out)
}

/**
 * Whether these bytes are the file a CIDv0 (Qm...) names: base58(0x12 0x20 sha256(dag-pb(unixfs file))). Covers a
 * single-block file, which every registration under the 256 KB limit is. A gateway is never trusted for content:
 * anything that does not hash to the CID stored on chain is refused.
 */
export function matchesCidV0(cid: string, bytes: Uint8Array): boolean {
  if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) return false
  let n = 0n
  for (const char of cid) n = n * 58n + BigInt(BASE58.indexOf(char))
  const size = varint(bytes.length)
  const file = Buffer.concat([Buffer.from([0x08, 0x02, 0x12]), size, bytes, Buffer.from([0x18]), size])
  const node = Buffer.concat([Buffer.from([0x0a]), varint(file.length), file])
  return n.toString(16).padStart(68, '0') === `1220${createHash('sha256').update(node).digest('hex')}`
}

/** Bounded ERC-8004 JSON metadata reader; no runtime or payment request. `ipfs` also reads ipfs://Qm... by hash. */
export async function readRegistrationMetadata(uri: string, options: { ipfs?: boolean } = {}): Promise<Record<string, unknown> | null> {
  try {
    let text: string
    if (uri.startsWith('data:')) {
      if (uri.length > 768 * 1024) return null
      const comma = uri.indexOf(',')
      if (comma < 0) return null
      const head = uri.slice(0, comma)
      if (!/^data:application\/json(?:;charset=utf-8)?(?:;base64)?$/i.test(head)) return null
      const body = uri.slice(comma + 1)
      text = head.includes(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body)
    } else if (/^https:\/\//i.test(uri)) {
      const r = await safeFetch(uri, { timeoutMs: 6_000, maxBytes: 256 * 1024 })
      if (!r.ok || r.status >= 400) return null
      text = r.body
    } else if (options.ipfs && uri.startsWith('ipfs://')) {
      const cid = uri.slice('ipfs://'.length)
      if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) return null
      const r = await safeFetch(IPFS_GATEWAY + cid, { timeoutMs: 4_000, maxBytes: 256 * 1024, responseType: 'bytes' })
      if (!r.ok || r.status !== 200 || !r.bodyBytes || !matchesCidV0(cid, r.bodyBytes)) return null
      text = Buffer.from(r.bodyBytes).toString('utf8')
    } else return null
    if (Buffer.byteLength(text, 'utf8') > 256 * 1024) return null
    const parsed: unknown = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const meta = parsed as Record<string, unknown>
    for (const key of ['services', 'endpoints']) {
      const value = meta[key]
      if (value != null && (!Array.isArray(value) || value.length > 64)) return null
    }
    return meta
  } catch { return null }
}
