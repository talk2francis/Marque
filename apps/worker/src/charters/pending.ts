import { AGENT_FOR_KIND, KIND_BY_CODE, V2, type CharterChainId, type ReferenceAgent } from '@marque/charters'
import { sessionGrantQueue, sessionRevokeQueue } from './sessions.js'
import { v2GrantQueue, v2RevokeQueue, type Reconciled } from './v2/keys.js'

export interface PendingKeyWork {
  chainId: CharterChainId; v1Grants: number; v1Revokes: number; v2Grants: number; v2Revokes: number
  /** The agents whose admin key this work needs: the watcher (Keel) for any v1 work, each v2 row's kind agent. */
  agents: ReferenceAgent[]
  /** The v2 grant queue's rows: which Charter, its kind and named executors, and its key row's status (null: never tried). */
  grants: Array<{ address: string; kind: number; executors: string[]; keyStatus: string | null; keyUpdatedAt: string | null }>
}

/** The four queues a key pass would work through on one chain. Exported with injectable readers for the tests. */
export interface KeyQueues {
  v1Grants(chainId: CharterChainId): Promise<unknown[]>
  v1Revokes(chainId: CharterChainId): Promise<unknown[]>
  v2Grants(chainId: CharterChainId): Promise<Array<{ kind: number; address?: string; executors?: string[]; key_status?: string | null; key_updated_at?: string | null }>>
  v2Revokes(chainId: CharterChainId): Promise<Array<{ agent: ReferenceAgent }>>
}
/** The live queues; failed grants re-enter the v2 grant queue only through an operator reconciliation record. */
export const liveQueues = (reconciled: Reconciled = []): KeyQueues => ({ v1Grants: sessionGrantQueue, v1Revokes: sessionRevokeQueue, v2Grants: (c) => v2GrantQueue(c, reconciled), v2Revokes: v2RevokeQueue })
const LIVE: KeyQueues = liveQueues()

/**
 * What a key pass would find to do, read without any key (S11 stays intact: admin keys are still loaded only by the
 * short-lived charters-keys process, and only when this says there is work).
 *
 * It runs the very queries the pass runs, so it counts every case the pass acts on: a new armed charter, a failed
 * grant old enough to retry, an ended or expired charter whose session is registered, and a revocation not yet
 * confirmed. A v2 charter that needs no session also counts once: the pass records it and it leaves the queue.
 * v2 is read only where v2 is deployed, exactly as the pass does.
 */
export async function pendingKeyWork(chains: readonly CharterChainId[], hasV2: (c: CharterChainId) => boolean = (c) => V2[c].fromBlock !== null, queues: KeyQueues = LIVE): Promise<PendingKeyWork[]> {
  const out: PendingKeyWork[] = []
  for (const chainId of chains) {
    const v2 = hasV2(chainId)
    const [g1, r1, g2, r2] = await Promise.all([
      queues.v1Grants(chainId), queues.v1Revokes(chainId),
      v2 ? queues.v2Grants(chainId) : Promise.resolve([]), v2 ? queues.v2Revokes(chainId) : Promise.resolve([]),
    ])
    const agents = new Set<ReferenceAgent>()
    if (g1.length + r1.length > 0) agents.add('keel')
    for (const g of g2) { const kind = KIND_BY_CODE[g.kind]; if (kind) agents.add(AGENT_FOR_KIND[kind]) }
    for (const r of r2) agents.add(r.agent)
    out.push({ chainId, v1Grants: g1.length, v1Revokes: r1.length, v2Grants: g2.length, v2Revokes: r2.length, agents: [...agents].sort(),
      grants: g2.map((g) => ({ address: (g.address ?? '').toLowerCase(), kind: g.kind, executors: g.executors ?? [], keyStatus: g.key_status ?? null, keyUpdatedAt: g.key_updated_at ?? null })) })
  }
  return out
}

export const anyKeyWork = (pending: readonly PendingKeyWork[]) => pending.some((p) => p.v1Grants + p.v1Revokes + p.v2Grants + p.v2Revokes > 0)

/**
 * The admin keys a pass must unlock: only those its queues need. A Range-only pass (CHARTERS_ACT_ONLY naming the Range
 * Keeper) needs Bound and nothing else, so it never unlocks the Keel, Lattice or Sluicegate keystores.
 */
export const agentsNeeded = (pending: readonly PendingKeyWork[]) => new Set(pending.flatMap((p) => p.agents))
