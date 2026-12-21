import 'server-only'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { sql } from 'drizzle-orm'
import { db, loadBlob, storeBlob } from '@marque/db'
import { safeFetch } from '@marque/probe'
import { network } from '@marque/commerce'
import { inspectImage } from './image-check'
import { gatewayUrls } from './gateway-urls'

const MAX_BYTES = 1_500_000

/** SVG is never sent to a browser. Reject active/external resources before rasterizing. */
export async function registryImageRaster(bytes: Uint8Array, contentType: string): Promise<Uint8Array | null> {
  if (!bytes.length || bytes.length > MAX_BYTES) return null
  if (contentType.split(';')[0]?.trim().toLowerCase() === 'image/svg+xml') {
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
    if (!/^(?:\s*<\?xml[^?]*\?>)?\s*<svg\b/i.test(text)
      || /<!DOCTYPE|<!ENTITY|<(?:script|foreignObject|iframe|object|embed|image|audio|video)\b|\bon[a-z]+\s*=|@import|&#|&[a-z]+;|\\/i.test(text)
      || /\b(?:href|src)\s*=\s*["'](?!#)/i.test(text)
      || /\burl\(\s*["']?(?!#)/i.test(text)) return null
  } else if (!inspectImage(bytes).ok) return null
  try {
    const image = await sharp(bytes, { limitInputPixels: 4_194_304, pages: 1 })
      .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
      .timeout({ seconds: 2 }).webp({ quality: 82 }).toBuffer()
    return image.length <= 512 * 1024 ? new Uint8Array(image) : null
  } catch { return null }
}

/**
 * What Marque knows about one agent's picture (21 Dec 2026), shared by every web process through Redis so a fresh
 * slot after a deploy knows which pictures can be served without fetching any of them.
 * `ok`: a checked raster is stored and served from /img/agent/<chain>/<token>. `sha` is the SHA-256 of that raster
 * (identical source images rasterize to identical bytes, whatever URL served them); `dhash` a 64-bit difference hash
 * of it, so a resized or re-encoded copy of the same artwork is recognised too.
 */
export interface PortraitRecord { ok: boolean; at: number; sha?: string; dhash?: string }

/*
 * Records and the warm-up lease live in the existing shared blob store (packages/db is inside the MCS source anchor, so
 * this front-end cache adds nothing there). loadBlob answers null both for "not stored" and "Redis unavailable"; with
 * Redis down every agent is simply unknown and the wall shows reference portraits only.
 */
async function storeRecord(key: string, value: PortraitRecord, keepMs: number): Promise<boolean> {
  return storeBlob(`rec:${key}`, Buffer.from(JSON.stringify(value)), keepMs)
}
async function loadRecords(keys: readonly string[]): Promise<Array<PortraitRecord | null>> {
  return Promise.all(keys.map(async (k) => {
    const raw = await loadBlob(`rec:${k}`)
    if (!raw) return null
    try { return JSON.parse(raw.toString('utf8')) as PortraitRecord } catch { return null }
  }))
}
/** One process at a time warms pictures. Best effort: two slots may rarely both warm once, which is bounded and harmless. */
async function takeLease(key: string, ms: number): Promise<boolean> {
  if (await loadBlob(`lease:${key}`)) return false
  return storeBlob(`lease:${key}`, Buffer.from(String(process.pid)), ms)
}

const RECORD_OK_MS = 7 * 24 * 3600_000
const RECORD_MISS_MS = 30 * 60_000
const BYTES_MS = 6 * 3600_000
const storeKey = (key: string) => `portrait:v1:${key}`

/** A 64-bit difference hash of a raster: 9 x 8 greyscale, one bit per left-to-right brightness step. */
export async function differenceHash(raster: Uint8Array): Promise<string | null> {
  try {
    const px = await sharp(raster).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer()
    let bits = 0n
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits = (bits << 1n) | (px[y * 9 + x]! > px[y * 9 + x + 1]! ? 1n : 0n)
    return bits.toString(16).padStart(16, '0')
  } catch { return null }
}

type PortraitSource = { url: string } | { inline: Uint8Array; type: string }

/**
 * The image URLs an agent's registration names, in order, as fetchable addresses: https as is, ipfs:// and ar://
 * through the same public gateways the answer reader uses (every one still goes through the SSRF guard), and an inline
 * data: image decoded here without any fetch. Anything else is ignored. At most four sources are tried.
 */
export function portraitSources(urls: ReadonlyArray<string | null | undefined>): PortraitSource[] {
  const out: PortraitSource[] = []
  const seen = new Set<string>()
  for (const raw of urls) {
    const u = raw?.trim()
    if (!u || u.length > 2_100_000) continue
    const data = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i.exec(u)
    if (data) {
      const bytes = Buffer.from(data[2]!.replace(/\s/g, ''), 'base64')
      if (bytes.length && bytes.length <= MAX_BYTES) out.push({ inline: new Uint8Array(bytes), type: data[1]!.toLowerCase() })
      continue
    }
    if (u.length > 2048 || !/^(?:https|ipfs|ar):\/\//i.test(u)) continue
    for (const url of gatewayUrls(u).slice(0, 2)) {
      if (/^https:\/\//i.test(url) && !seen.has(url)) { seen.add(url); out.push({ url }) }
    }
  }
  return out.slice(0, 4)
}

const cached = new Map<string, { until: number; bytes: Uint8Array | null }>()
const pending = new Map<string, Promise<Uint8Array | null>>()

async function declaredImages(chainId: 56 | 97, tokenId: string): Promise<Array<string | null>> {
  const rows = await db().transaction(async tx => {
    await tx.execute(sql`set transaction read only`)
    await tx.execute(sql`set local statement_timeout = '1500ms'`)
    return tx.execute(sql`select image_url, raw_metadata #>> '{offchain_content,image}' as declared_image
      from agent where id = ${`${chainId}:${network(chainId).identityRegistry.toLowerCase()}:${tokenId}`}
      and chain_id = ${chainId} and token_id = ${tokenId} limit 1`)
  }) as unknown as Array<{ image_url: string | null; declared_image: string | null }>
  return [rows[0]?.image_url ?? null, rows[0]?.declared_image ?? null]
}

/** Fetch, check and store one picture. Records a miss only when the lookup completed and found nothing usable. */
async function resolvePortrait(chainId: 56 | 97, tokenId: string): Promise<Uint8Array | null> {
  const key = `${chainId}:${tokenId}`
  let image: Uint8Array | null = null
  for (const s of portraitSources(await declaredImages(chainId, tokenId))) {
    if ('inline' in s) image = await registryImageRaster(s.inline, s.type)
    else {
      const result = await safeFetch(s.url, { responseType: 'bytes', maxBytes: MAX_BYTES, timeoutMs: 2000, maxRedirects: 2, headers: { accept: 'image/webp,image/png,image/jpeg,image/svg+xml' } })
      if (!result.ok || result.status !== 200 || !result.bodyBytes) continue
      image = await registryImageRaster(result.bodyBytes, result.headers['content-type'] ?? '')
    }
    if (image) break
  }
  if (image) {
    const record: PortraitRecord = { ok: true, at: Date.now(), sha: createHash('sha256').update(image).digest('hex').slice(0, 32) }
    const dhash = await differenceHash(image)
    if (dhash) record.dhash = dhash
    await storeBlob(storeKey(key), Buffer.from(image), BYTES_MS)
    await storeRecord(storeKey(key), record, RECORD_OK_MS)
  } else await storeRecord(storeKey(key), { ok: false, at: Date.now() } satisfies PortraitRecord, RECORD_MISS_MS)
  return image
}

/**
 * Current declared artwork for /img/agent/<chain>/<token>: this process's memory, then the shared copy in Redis, then a
 * bounded fetch of the registration's own image (a changed picture shows within six hours, when the shared copy expires).
 * A recent miss is not fetched again until its record expires (30 minutes).
 * No registry row is edited.
 */
export async function registryPortrait(chainId: 56 | 97, tokenId: string): Promise<Uint8Array | null> {
  const key = `${chainId}:${tokenId}`, known = cached.get(key)
  if (known && known.until > Date.now()) return known.bytes
  const running = pending.get(key)
  if (running) return running
  const work = (async () => {
    const stored = await loadBlob(storeKey(key))
    let bytes: Uint8Array | null = stored ? new Uint8Array(stored) : null
    if (!bytes) {
      const [record] = await loadRecords([storeKey(key)])
      const miss = record?.ok === false
      // Fetching is bounded per process; reading the shared copy above is not.
      bytes = miss || pending.size > 32 ? null : await resolvePortrait(chainId, tokenId)
    }
    cached.set(key, { until: Date.now() + (bytes ? 600_000 : 60_000), bytes })
    if (cached.size > 128) cached.delete(cached.keys().next().value!)
    return bytes
  })().catch(() => null).finally(() => { pending.delete(key) })
  pending.set(key, work)
  return work
}

const IDENTITY = /^(56|97):(?:0x[0-9a-fA-F]{40}:)?([1-9]\d{0,19})$/
/** The chain and token of an agent id, when it is an ERC-8004 identity. */
export function identityOf(agentId: string): { chainId: 56 | 97; tokenId: string } | null {
  const m = IDENTITY.exec(agentId)
  return m ? { chainId: Number(m[1]) as 56 | 97, tokenId: m[2]! } : null
}

/**
 * The shared records for these agents, for the marketplace wall (concurrent reads on one Redis connection). Never
 * fetches an image. An agent with no readable record is left out: the wall does not draw it.
 */
export async function portraitRecords(agentIds: readonly string[]): Promise<Map<string, PortraitRecord> | null> {
  const ids = agentIds.flatMap((id) => { const ident = identityOf(id); return ident ? [{ id, ident }] : [] })
  const raw = await loadRecords(ids.map((x) => storeKey(`${x.ident.chainId}:${x.ident.tokenId}`)))
  const out = new Map<string, PortraitRecord>()
  raw.forEach((r, i) => {
    const rec = r
    if (rec && typeof rec.ok === 'boolean' && typeof rec.at === 'number') out.set(ids[i]!.id, rec)
  })
  return out
}

/**
 * Look up pictures no process has recorded yet, after the page has been sent (never in its render): at most `limit`
 * per call, four at a time, and only by the process holding a one-minute lease, so the two web slots do not both
 * fetch. Each lookup stores its result for every process.
 */
export async function warmPortraits(agentIds: readonly string[], limit = 48): Promise<number> {
  if (!agentIds.length || !(await takeLease('portrait-warm:v1', 60_000))) return 0
  const todo = agentIds.flatMap((id) => { const x = identityOf(id); return x ? [x] : [] }).slice(0, limit)
  let done = 0
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(todo.slice(i, i + 4).map((x) => registryPortrait(x.chainId, x.tokenId).then(() => { done++ }).catch(() => undefined)))
  }
  return done
}
