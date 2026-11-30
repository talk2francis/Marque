import type { Address, PublicClient } from 'viem'
import { zeroAddress } from 'viem'
import { agenticCommerceAbi, evaluatorRouterAbi } from '@marque/commerce'

/**
 * When the keeper may settle a job.
 *
 * Settling a disputed job without a reject quorum pays the agent and ends the buyer's chance to reclaim the payment
 * at expiry. So on a disputed job the keeper settles only when the reject quorum is reached, which refunds the buyer.
 * Otherwise it leaves the job alone. Anything it cannot read is also left alone.
 */
export interface KeeperFacts {
  /** The job's provider on chain, lower case. Empty when the job is no longer waiting. */
  provider?: string
  /** AgenticCommerce status; 2 is Submitted. */
  status: number
  submittedAt: bigint
  disputeWindow: bigint
  /** Timestamp of the block every other value was read at. */
  blockTime: bigint
  disputed: boolean
  rejectVotes: number
  /** The quorum the policy stored for this job when it was disputed. Later quorum changes do not apply to it. */
  quorum: number
  /** The policy's own answer for this job: 0 undecided, 1 approve, 2 reject. */
  verdict: number
}

export type KeeperDecision =
  | { action: 'settle'; reason: 'window_closed_undisputed' | 'reject_quorum_reached' }
  | { action: 'skip'; reason: 'not_submitted' | 'window_open' | 'disputed_without_quorum' | 'disputed_verdict_not_reject' | 'outside_not_our_agent' | 'outside_disputed' }

const SUBMITTED = 2
const VERDICT_REJECT = 2

export function decideSettle(f: KeeperFacts): KeeperDecision {
  if (f.status !== SUBMITTED || f.submittedAt <= 0n) return { action: 'skip', reason: 'not_submitted' }
  if (f.disputed) {
    if (f.quorum <= 0 || f.rejectVotes < f.quorum) return { action: 'skip', reason: 'disputed_without_quorum' }
    if (f.verdict !== VERDICT_REJECT) return { action: 'skip', reason: 'disputed_verdict_not_reject' }
    return { action: 'settle', reason: 'reject_quorum_reached' }
  }
  // A dispute is only possible inside the window, so once this block is past it, "not disputed" is final.
  if (f.blockTime <= f.submittedAt + f.disputeWindow) return { action: 'skip', reason: 'window_open' }
  return { action: 'settle', reason: 'window_closed_undisputed' }
}

/**
 * A job hired outside Marque. The keeper settles it only for one of our own agents, and only when it was never
 * disputed. Both come from the chain, so a wrong database row cannot make it settle anything else.
 */
export function decideOutsideSettle(f: KeeperFacts, ourWallets: ReadonlySet<string>): KeeperDecision {
  const d = decideSettle(f)
  if (d.action === 'skip' && (d.reason === 'not_submitted' || d.reason === 'window_open')) return d
  if (!f.provider || !ourWallets.has(f.provider)) return { action: 'skip', reason: 'outside_not_our_agent' }
  if (f.disputed || d.reason !== 'window_closed_undisputed') return { action: 'skip', reason: 'outside_disputed' }
  return d
}

export const keeperPolicyAbi = [
  { type: 'function', name: 'disputed', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'rejectVotes', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'disputeQuorumSnapshot', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'submittedAt', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'disputeWindow', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'check', stateMutability: 'view', inputs: [{ type: 'uint256' }, { type: 'bytes' }], outputs: [{ type: 'uint8' }, { type: 'bytes32' }] },
] as const

type Reader = Pick<PublicClient, 'readContract'>

/**
 * Reads one job at one block, from the policy the router has for that job (not the network default: a job can be
 * registered with another policy). Throws when anything is missing, and the keeper skips the job.
 */
export async function readKeeperFacts(
  pub: Reader, at: { commerce: Address; router: Address }, jobId: bigint, block: { number: bigint; timestamp: bigint },
): Promise<KeeperFacts> {
  const blockNumber = block.number
  const job = await pub.readContract({ address: at.commerce, abi: agenticCommerceAbi, functionName: 'getJob', args: [jobId], blockNumber }) as { status: number; provider: Address }
  const status = Number(job.status)
  const none = { submittedAt: 0n, disputeWindow: 0n, blockTime: block.timestamp, disputed: false, rejectVotes: 0, quorum: 0, verdict: 0 }
  // The router clears a job's policy once it is settled, so stop here for anything no longer waiting.
  if (status !== SUBMITTED) return { status, ...none }
  const policy = await pub.readContract({ address: at.router, abi: evaluatorRouterAbi, functionName: 'jobPolicy', args: [jobId], blockNumber }) as Address
  if (!policy || policy.toLowerCase() === zeroAddress) throw new Error('the router has no policy for this job')
  const p = { address: policy, abi: keeperPolicyAbi, blockNumber } as const
  const [disputed, rejectVotes, quorum, submittedAt, disputeWindow, check] = await Promise.all([
    pub.readContract({ ...p, functionName: 'disputed', args: [jobId] }),
    pub.readContract({ ...p, functionName: 'rejectVotes', args: [jobId] }),
    pub.readContract({ ...p, functionName: 'disputeQuorumSnapshot', args: [jobId] }),
    pub.readContract({ ...p, functionName: 'submittedAt', args: [jobId] }),
    pub.readContract({ ...p, functionName: 'disputeWindow' }),
    pub.readContract({ ...p, functionName: 'check', args: [jobId, '0x'] }),
  ])
  return { status, provider: String(job.provider).toLowerCase(), submittedAt, disputeWindow, blockTime: block.timestamp, disputed, rejectVotes: Number(rejectVotes), quorum: Number(quorum), verdict: Number(check[0]) }
}
