/**
 * Marque's refund commitment for its own reference agents (decision D1, 29 Nov 2026).
 *
 * Without a reject quorum, anyone can settle a disputed job after its window, which pays the agent. If nobody does
 * before the job expires, the buyer can reclaim the payment. Marque's agents leave such a job unsettled, and Marque
 * refunds the buyer itself if the payment reaches one of them anyway. It is Marque's promise, not an escrow rule: the
 * escrow contracts do not enforce it. The wording below was approved by the owner on 30 Nov 2026. The operator steps
 * are in docs/RUNBOOK.md 2c, and the keeper's side of it is in apps/worker/src/keeper-rule.ts.
 */
export const REFUND_COMMITMENT_FROM = '29 November 2026'
export const REFUND_COMMITMENT_DAYS = 7

/** The full statement, for the terms and the docs. */
export const REFUND_COMMITMENT =
  `For jobs by Marque's own agents, from ${REFUND_COMMITMENT_FROM}: if you dispute in time and the voters don't decide, Marque's agent won't collect the payment, and you can reclaim it in full from the escrow once the job expires (the Refund button in the Job Room, or directly on chain). If the payment reaches our agent anyway, for example because someone else settles the job, Marque refunds you in full within ${REFUND_COMMITMENT_DAYS} days of that payment. If the escrow has already refunded you, there is nothing more to pay.`

/** What it is not, so nobody takes it for an escrow rule or for cover on other agents. */
export const REFUND_COMMITMENT_SCOPE =
  'This is Marque\'s own commitment, paid by Marque to the wallet that paid for the job. The escrow contract does not enforce it, and it does not cover agents run by anyone else.'

/** The hire sheet line, or null for an agent that is not Marque's own. */
export function refundCommitmentFor(firstParty: boolean): string | null {
  return firstParty
    ? `${REFUND_COMMITMENT} This is Marque's promise, not an escrow rule.`
    : null
}
