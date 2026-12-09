import { sql } from 'drizzle-orm'
import { getAddress, type Address, type PublicClient } from 'viem'
import { chartersDb } from '@marque/db'
import { chainClient } from '@marque/commerce'
import {
  readiness, blockedIds, KIND_BY_CODE, KIND_NAMES, V2,
  type CharterChainId, type CharterKind, type CheckId, type Readiness, type ReadinessInput,
} from '@marque/charters'

/**
 * Owner alerts for Charters (DD 02.2), through the same opt-in Telegram follow as the quest reminders: a chat that
 * follows a wallet (/watch, deleted on /stop) gets one message when one of that wallet's armed Charters cannot act
 * (funding, allowance, price data, market pause, liquidity, position) and one when it can again. Read-only; a read
 * that fails changes nothing and sends nothing.
 */
export type CharterAlertState = Record<string, CheckId[]>

export interface CharterReading {
  key: string
  label: string
  url: string
  readiness: Readiness
}

const rowsOf = <T>(r: unknown) => ((r as { rows?: unknown[] }).rows ?? (r as unknown[])) as T[]
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const CHAIN: Record<CharterChainId, string> = { 56: 'BNB Smart Chain', 97: 'BSC testnet' }

/** The armed v2 Charters a wallet owns, from the index. */
export async function armedChartersOf(owner: string): Promise<ReadinessInput[]> {
  const rows = rowsOf<{ chain_id: number; address: string; kind: number; owner: string; params: Record<string, unknown>; totals: Record<string, unknown> }>(
    await chartersDb().execute(sql`select chain_id, address, kind, owner, params, totals from charter_v2
      where owner = ${owner.toLowerCase()} and ended_at is null and expires_at > now() order by created_block limit 20`))
  return rows.flatMap((r) => {
    const chainId = r.chain_id as CharterChainId
    const kind = KIND_BY_CODE[r.kind] as CharterKind | undefined
    if (!kind || (chainId !== 56 && chainId !== 97)) return []
    const params = r.params as { params?: { p?: Record<string, unknown> }; tokenId?: unknown }
    const p = params.params?.p ?? {}
    const pool = typeof p['pool'] === 'string' ? V2[chainId].pools.find((x) => x.address.toLowerCase() === String(p['pool']).toLowerCase()) : undefined
    const positionId = kind === 'range' ? String(r.totals['tokenId'] ?? params.tokenId ?? '') || null : null
    return [{ chainId, kind, address: getAddress(r.address) as Address, owner: getAddress(r.owner) as Address, status: 'armed' as const, p, positionId, quote: pool?.quote ?? null, spent: String(r.totals['spent'] ?? '0') }]
  })
}

export async function readOwnerCharters(owner: string, base: string): Promise<CharterReading[]> {
  const inputs = await armedChartersOf(owner)
  return Promise.all(inputs.map(async (x) => ({
    key: `${x.chainId}:${x.address.toLowerCase()}`,
    label: `${KIND_NAMES[x.kind]} ${short(x.address)} on ${CHAIN[x.chainId]}`,
    url: `${base}/charters/${x.chainId}/${x.address}`,
    readiness: await readiness(chainClient(x.chainId) as unknown as PublicClient, x),
  })))
}

/**
 * The messages for one wallet and its next alert state. A Charter is reported when a check newly blocks it, and once
 * when every check reads clear again (canAct 'yes' only: an unread check never counts as recovery). A reading with nothing blocked but something unread keeps the previous state.
 * Charters that ended or expired leave the state without a message (their own page says so).
 */
export function charterEvents(prev: CharterAlertState, readings: CharterReading[]): { events: Array<{ key: string; text: string }>; state: CharterAlertState } {
  const state: CharterAlertState = {}
  const events: Array<{ key: string; text: string }> = []
  for (const r of readings) {
    const before = prev[r.key] ?? []
    const now = blockedIds(r.readiness)
    if (now.length === 0 && r.readiness.canAct === 'unknown') { if (prev[r.key]) state[r.key] = before; continue }
    state[r.key] = now
    const added = now.filter((id) => !before.includes(id))
    if (added.length) {
      const why = r.readiness.checks.filter((c) => added.includes(c.id)).map((c) => c.detail).join(' ')
      events.push({ key: `charter:${r.key}:blocked:${now.join(',')}`, text: `A readiness check found a problem with your ${r.label}: it cannot act until this is fixed. ${why}\n${r.url}` })
    } else if (before.length && !now.length) {
      events.push({ key: `charter:${r.key}:clear`, text: `The readiness checks on your ${r.label} no longer find a problem (funds, allowance, price data, market pause, liquidity). They are not a full simulation, so this does not promise it will act.\n${r.url}` })
    }
  }
  return { events, state }
}
