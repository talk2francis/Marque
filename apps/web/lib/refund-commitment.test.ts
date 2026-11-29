import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REFUND_COMMITMENT, REFUND_COMMITMENT_SCOPE, refundCommitmentFor } from './refund-commitment'

// Line breaks in the source must not hide a sentence from these checks.
const src = (p: string) => readFileSync(join(import.meta.dirname, '..', p), 'utf8').replace(/\s+/g, ' ')

describe('refund commitment (D1)', () => {
  it('is shown only for Marque reference agents', () => {
    expect(refundCommitmentFor(false)).toBeNull()
    expect(refundCommitmentFor(true)).toContain(REFUND_COMMITMENT)
  })
  it('says it is Marque\'s promise, and not for other agents', () => {
    expect(REFUND_COMMITMENT).toContain('For jobs by Marque\'s own agents, from 29 November 2026')
    expect(REFUND_COMMITMENT).toContain('in full within 7 days of that payment')
    expect(REFUND_COMMITMENT).toContain('If the escrow has already refunded you, there is nothing more to pay.')
    expect(REFUND_COMMITMENT_SCOPE).toContain('does not enforce it')
    expect(REFUND_COMMITMENT_SCOPE).toContain('does not cover agents run by anyone else')
  })
  it('no page still counts the 7 days from the end of the window, and the Job Room has the button it names', () => {
    for (const p of ['lib/refund-commitment.ts', 'app/docs/page.tsx', 'app/docs/faq/faq.ts', 'app/docs/articles.ts', 'app/_components/home/home-faq.ts', 'app/_components/HireSheet.tsx']) {
      expect(src(p), p).not.toMatch(/days of the window closing|refunds you itself if the voters do not decide/)
    }
    expect(src('app/jobs/[chainId]/[jobId]/JobActions.tsx')).toContain(">Refund {p.priceLabel ?? 'your payment'}</Button>")
  })
  it('every place that explains a dispute gives both no-quorum outcomes', () => {
    for (const p of ['app/docs/page.tsx', 'app/docs/faq/faq.ts', 'app/docs/articles.ts', 'app/_components/home/home-faq.ts', 'app/_components/HireSheet.tsx', 'app/jobs/[chainId]/[jobId]/JobActions.tsx', 'lib/job-copy.ts']) {
      expect(src(p), p).toMatch(/anyone can settle (it|the job) after/)
      expect(src(p), p).toMatch(/reclaim the full payment/)
    }
  })
  it('no page says a dispute locks the payment until it is decided, or that Marque can never refund', () => {
    for (const p of ['app/page.tsx', 'app/docs/page.tsx', 'app/docs/faq/faq.ts', 'app/docs/articles.ts', 'app/_components/home/home-faq.ts', 'app/_components/HireSheet.tsx', 'app/agents/_storefront/Storefront.tsx', 'app/jobs/[chainId]/[jobId]/JobActions.tsx', 'lib/job-copy.ts', 'app/docs/whitepaper.ts', 'app/judge/page.tsx']) {
      expect(src(p), p).not.toMatch(/stays locked until it is decided|Marque cannot refund you|stops the automatic payout|, unless (you dispute|the buyer reports a problem)|unless you dispute|stays in escrow (while independent voters decide|meanwhile|until then)|[Ii]ndependent voters|if (not|you do not dispute), (the agent is paid|the payment (is released|goes) to)|otherwise (the agent|\{p\.agentName\}) is paid/)
    }
  })
})
