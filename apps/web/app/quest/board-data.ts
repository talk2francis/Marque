import 'server-only'
import { sql } from 'drizzle-orm'
import { cachedProjection, db, isFirstParty } from '@marque/db'
import { assetAt, CAMPAIGN, formatAmount, pgArray } from '@marque/commerce'
import { questProjection } from '../../lib/quest-api'
import { setAndEarnShelf } from '../../lib/set-and-earn-shelf'
import { agentPortraits } from '../../lib/agent-portraits'
import { registryImageUrl } from '../../lib/avatar-source'
import {
  completedInWindow, pickAgent, type AgentExtra, type BoardExtras, type BoardQuest, type JobExtra, type ReceivedHire,
} from './both-sides-model'

/**
 * Everything the Both sides board needs for one wallet, read only: the cached quest projection (`questFor`) plus the
 * few facts it does not carry (each job's price, the hired agents' pictures, the chosen agent's own hires in the
 * window, and the Set and Earn shelf). Nothing here writes, and no paying wallet's address leaves the server.
 */

const rowsOf = (r: unknown) => (((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as Array<Record<string, unknown>>)
const str = (v: unknown): string | null => (v == null ? null : String(v))
const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString())
/** The most jobs of one agent the board lists. */
const RECEIVED_LIMIT = 60

/** "0.10 U" from the job's deposit (or budget) when its token is one Marque knows; otherwise no price. */
function priceOf(chainId: number, token: unknown, raw: unknown): string | null {
  const t = str(token)
  const amount = str(raw)
  if (!t || !amount || !/^\d+$/.test(amount)) return null
  const asset = assetAt(chainId, t)
  if (!asset) return null
  const symbol = chainId === 97 && !/^test /i.test(asset.symbol) ? `test ${asset.symbol}` : asset.symbol
  return `${formatAmount(amount, asset.decimals)} ${symbol}`
}

async function ownJobs(q: BoardQuest): Promise<Record<string, JobExtra>> {
  const hires = q.hire.hires
  if (!hires.length) return {}
  const rows = rowsOf(await db().execute(sql`
    select j.chain_id, j.job_id, j.budget_raw, j.funded_at, j.completed_at, c.token, c.funded_raw
    from campaign_job j left join commerce_job c on c.chain_id = j.chain_id and c.job_id = j.job_id
    where j.client = ${q.address.toLowerCase()} and j.chain_id = any(${pgArray([...new Set(hires.map((h) => h.chainId))])}::int[])`))
  const out: Record<string, JobExtra> = {}
  for (const r of rows) {
    const chainId = Number(r['chain_id'])
    out[`${chainId}:${r['job_id']}`] = {
      price: priceOf(chainId, r['token'], r['funded_raw'] ?? r['budget_raw']),
      completedInWindow: completedInWindow(iso(r['funded_at']), iso(r['completed_at'])),
    }
  }
  return out
}

async function hiredAgents(q: BoardQuest): Promise<Record<string, AgentExtra>> {
  const pairs = [...new Map(q.hire.hires.filter((h) => h.agent.tokenId).map((h) => [`${h.chainId}:${h.agent.tokenId}`, { chainId: h.chainId, tokenId: h.agent.tokenId! }])).values()]
  if (!pairs.length) return {}
  const rows = rowsOf(await db().execute(sql`
    with wanted as (select * from unnest(${pgArray(pairs.map((p) => p.chainId))}::int[], ${pgArray(pairs.map((p) => p.tokenId))}::text[]) as w(chain_id, token_id))
    select a.id, a.chain_id, a.token_id, a.image_url, a.raw_metadata #>> '{offchain_content,image}' as meta_image
    from wanted w join agent a on a.chain_id = w.chain_id and a.token_id = w.token_id`))
  const portraits = await agentPortraits(rows.map((r) => String(r['id'])))
  const out: Record<string, AgentExtra> = {}
  for (const r of rows) {
    const id = String(r['id'])
    out[`${r['chain_id']}:${r['token_id']}`] = {
      id,
      imageUrl: portraits.get(id) ?? registryImageUrl(r['image_url']) ?? registryImageUrl(r['meta_image']),
      reference: isFirstParty(Number(r['chain_id']), String(r['token_id'])),
    }
  }
  return out
}

/**
 * The chosen agent's jobs in the window paid by anyone but its builder (owner and agent wallet), as the build check
 * reads them (campaign-quest.ts buildChecks): same chain, provider is a builder wallet.
 */
async function receivedHires(owner: string, agent: { chainId: number; agentWallet?: string | null }): Promise<{ list: ReceivedHire[]; more: boolean }> {
  const builder = [...new Set([owner.toLowerCase(), ...(agent.agentWallet ? [agent.agentWallet.toLowerCase()] : [])])]
  const rows = rowsOf(await db().execute(sql`
    select j.chain_id, j.job_id, j.client, j.status, j.created_at, j.funded_at, j.completed_at, j.budget_raw, c.token, c.funded_raw
    from campaign_job j left join commerce_job c on c.chain_id = j.chain_id and c.job_id = j.job_id
    where j.chain_id = ${agent.chainId} and j.provider = any(${pgArray(builder)}::text[]) and j.client <> all(${pgArray(builder)}::text[])
      and coalesce(j.funded_at, j.created_at) >= ${CAMPAIGN.start}::timestamptz and coalesce(j.funded_at, j.created_at) <= ${CAMPAIGN.end}::timestamptz
    order by coalesce(j.funded_at, j.created_at), j.job_id::numeric
    limit ${RECEIVED_LIMIT + 1}`))
  const buyers = new Map<string, number>()
  const list = rows.slice(0, RECEIVED_LIMIT).map((r): ReceivedHire => {
    const client = String(r['client'])
    if (!buyers.has(client)) buyers.set(client, buyers.size + 1)
    const chainId = Number(r['chain_id'])
    const fundedAt = iso(r['funded_at'])
    return {
      chainId, jobId: String(r['job_id']), buyer: buyers.get(client)!, at: (fundedAt ?? iso(r['created_at']))!,
      status: Number(r['status']), completedInWindow: completedInWindow(fundedAt, iso(r['completed_at'])),
      price: priceOf(chainId, r['token'], r['funded_raw'] ?? r['budget_raw']),
    }
  })
  return { list, more: rows.length > RECEIVED_LIMIT }
}

async function shelfCounts(): Promise<Record<string, number>> {
  const shelf = await setAndEarnShelf().catch(() => null)
  return Object.fromEntries((shelf?.agents ?? []).map((a) => [`${a.chainId}:${a.tokenId}`, a.hirers]))
}

async function extrasFor(q: BoardQuest, wanted: string | null): Promise<BoardExtras> {
  const agent = pickAgent(q, wanted)
  const [jobs, agents, received, shelf] = await Promise.all([
    ownJobs(q).catch(() => ({})),
    hiredAgents(q).catch(() => ({})),
    agent ? receivedHires(q.address, agent).catch(() => null) : Promise.resolve(null),
    shelfCounts(),
  ])
  return { jobs, agents, received: received?.list ?? null, receivedMore: received?.more ?? false, shelf }
}

export interface BoardInput { q: BoardQuest; readAt: string; stale: boolean; extras: BoardExtras }

/** The board's inputs for one wallet, or null when the quest projection cannot be read. */
export async function boardInput(address: string, wanted: string | null = null): Promise<BoardInput | null> {
  const p = await questProjection(address).catch(() => null)
  if (!p) return null
  const q: BoardQuest = p.value
  const agent = pickAgent(q, wanted)
  const key = `quest-sides:v1:${address.toLowerCase()}:${agent ? `${agent.chainId}:${agent.tokenId}` : 'none'}`
  const extras = await cachedProjection(key, () => extrasFor(q, wanted), { freshMs: 60_000, timeoutMs: 8_000, staleWhileRevalidate: true })
    .then((x) => x.value).catch(() => null)
  return { q, readAt: p.computedAt, stale: p.stale, extras: extras ?? { jobs: {}, agents: {}, received: null, receivedMore: false, shelf: {} } }
}
