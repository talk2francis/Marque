import { agenticCommerceAbi, chainClient, disputeWindowSeconds, isSupportedChain, network, timeline } from '@marque/commerce'
import { reviewReminderIcs } from '../../../../../lib/review-reminder'

export const dynamic = 'force-dynamic'

/** GET /jobs/{chain}/{job}/review.ics: a reminder before a delivered job's review window closes, read from chain (DD 03.2). */
export async function GET(_req: Request, { params }: { params: Promise<{ chainId: string; jobId: string }> }) {
  const { chainId: c, jobId } = await params
  const cid = Number(c)
  if (!isSupportedChain(cid) || !/^\d{1,12}$/.test(jobId)) return new Response('Not found', { status: 404 })
  const [job, windowS] = await Promise.all([
    chainClient(cid).readContract({ address: network(cid).commerce, abi: agenticCommerceAbi, functionName: 'getJob', args: [BigInt(jobId)] }).catch(() => null) as Promise<null | { id: bigint; status: number; expiredAt: bigint; submittedAt: bigint }>,
    disputeWindowSeconds(cid).catch(() => null),
  ])
  if (!job || job.id === 0n || windowS === null) return new Response('Job not found', { status: 404 })
  // Status 2 is Submitted: delivered and under review. Any other status has no review window to remind about.
  if (job.status !== 2 || job.submittedAt === 0n) return new Response('This job is not under review', { status: 404 })
  const now = Math.floor(Date.now() / 1000)
  const t = timeline({ state: 'SUBMITTED', expiredAt: Number(job.expiredAt) }, Number(job.submittedAt), windowS, now)
  const ics = t.reviewEndsAt === null ? null : reviewReminderIcs({ chainId: cid, jobId, reviewEndsAt: t.reviewEndsAt, nowSeconds: now })
  if (!ics) return new Response('The review window has closed', { status: 404 })
  return new Response(ics, { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="review-${jobId}.ics"`, 'Cache-Control': 'public, max-age=300' } })
}
