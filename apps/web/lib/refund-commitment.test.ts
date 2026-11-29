import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REFUND_COMMITMENT, REFUND_COMMITMENT_SCOPE, refundCommitmentFor } from './refund-commitment'

const src = (p: string) => readFileSync(join(import.meta.dirname, '..', p), 'utf8')

describe('refund commitment (D1)', () => {
  it('is shown only for Marque reference agents', () => {
    expect(refundCommitmentFor(false)).toBeNull()
    expect(refundCommitmentFor(true)).toContain('in full within 7 days of the window closing')
  })
  it('says it is Marque\'s promise, and not for other agents', () => {
    expect(REFUND_COMMITMENT).toContain('Marque\'s own reference agents')
    expect(REFUND_COMMITMENT).toContain('within 7 days of the window closing')
    expect(REFUND_COMMITMENT_SCOPE).toContain('does not enforce it')
    expect(REFUND_COMMITMENT_SCOPE).toContain('does not cover agents run by anyone else')
  })
  it('no page says a dispute locks the payment until it is decided, or that Marque can never refund', () => {
    for (const p of ['app/page.tsx', 'app/docs/page.tsx', 'app/docs/faq/faq.ts', 'app/docs/articles.ts', 'app/_components/home/home-faq.ts', 'app/_components/HireSheet.tsx', 'app/agents/_storefront/Storefront.tsx', 'app/jobs/[chainId]/[jobId]/JobActions.tsx']) {
      expect(src(p), p).not.toMatch(/stays locked until it is decided|Marque cannot refund you|stops the automatic payout|, unless you dispute\.|stays in escrow (while independent voters decide|meanwhile|until then)/)
    }
  })
})
