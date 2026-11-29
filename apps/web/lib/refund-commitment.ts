/**
 * Marque's refund commitment for its own reference agents (decision D1, 29 Nov 2026).
 *
 * BNB Chain's policy pays the agent when a disputed job does not collect enough reject votes before the window ends.
 * For jobs delivered by Marque's own reference agents, Marque refunds the buyer itself in that case. It is Marque's
 * promise, not an escrow rule: the escrow contracts do not enforce it. The operator steps are in docs/RUNBOOK.md 2c.
 */
export const REFUND_COMMITMENT_FROM = '29 November 2026'
export const REFUND_COMMITMENT_DAYS = 7

/** The full statement, for the terms and the docs. */
export const REFUND_COMMITMENT =
  `From ${REFUND_COMMITMENT_FROM}, for jobs delivered by Marque's own reference agents: if you dispute in time and the escrow's voters do not decide before the review window closes, Marque refunds your payment in full within ${REFUND_COMMITMENT_DAYS} days of the window closing.`

/** What it is not, so nobody takes it for an escrow rule or for cover on other agents. */
export const REFUND_COMMITMENT_SCOPE =
  'This is Marque\'s own commitment, paid by Marque to the wallet that paid for the job. The escrow contract does not enforce it, and it does not cover agents run by anyone else.'

/** The hire sheet line, or null for an agent that is not Marque's own. */
export function refundCommitmentFor(firstParty: boolean): string | null {
  return firstParty
    ? `This is one of Marque's own agents. If you dispute in time and the voters do not decide, Marque refunds you in full within ${REFUND_COMMITMENT_DAYS} days of the window closing. This is Marque's promise, not an escrow rule.`
    : null
}
