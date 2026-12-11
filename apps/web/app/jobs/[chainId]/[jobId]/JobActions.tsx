'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAccount, useConfig } from 'wagmi'
import { useConnectModal } from '@rainbow-me/rainbowkit'
import { readContract, switchChain, waitForTransactionReceipt, writeContract } from '@wagmi/core'
import { erc20Abi, type Hex } from 'viem'
import {
  cancelCall, claimRefundCall, disputeCall, friendlyError, formatAmount, NETWORKS, agenticCommerceAbi, evaluatorRouterAbi,
  remainingPaymentCalls, useRate, type Call, type ChainId, type FriendlyError, type HireTerms,
} from '@marque/commerce/client'
import { Button, ButtonLink, ErrorNote, Modal, StarInput, TxStepper, type TxStep } from '../../../_components/ui'
import { toast } from '../../../../lib/toast'
import { trackJobStep } from '../../../../lib/track'
import { encodeReason } from '@marque/conformance/criteria'
import { explorerTx } from '../../../../lib/network'
import { utcStamp } from '../../../../lib/time'

/**
 * What the buyer can do from here, by state (DESIGN-SYSTEM.md 8.6). Every write is
 * signed by the wallet that opened the job; the page refreshes from the chain until
 * the job reaches a final state.
 */
export interface JobActionProps {
  chainId: ChainId
  jobId: string
  state: string
  client: string | null
  agentName: string
  agentKey: string | null
  priceLabel: string | null
  resume: { priceRaw: string; provider: `0x${string}`; description: string; expiredAt: string; token: { address: `0x${string}`; symbol: string; decimals: number; isDefault: boolean } } | null
  fundingDeadline: number | null
  refundFrom: number | null
  reviewEndsAt: number | null
  submitDeadline: number | null
  rated: { stars: number; tx: string | null } | null
  /** When a written criterion was not met: the reason, prefilled, that a dispute can carry on chain. */
  rejectReason?: string | null
}

const TERMINAL = new Set(['CANCELLED', 'PAID', 'REFUNDED'])

export function JobActions(p: JobActionProps) {
  const router = useRouter()
  const config = useConfig()
  const { address, isConnected, chainId: walletChain } = useAccount()
  const { openConnectModal } = useConnectModal()
  const { state: rateState, rate } = useRate()
  const [stars, setStars] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<FriendlyError | null>(null)
  const [steps, setSteps] = useState<TxStep[] | null>(null)
  const [confirmDispute, setConfirmDispute] = useState(false)
  const [now, setNow] = useState<number | null>(null)
  // Quick answers (SPEC-WORKSPACE 2.3): committed in the same signed rating, nothing extra to sign.
  const [answered, setAnswered] = useState<'yes' | 'partly' | 'no' | null>(null)
  const [onTime, setOnTime] = useState<'yes' | 'no' | null>(null)
  const [again, setAgain] = useState<'yes' | 'no' | null>(null)

  useEffect(() => { setNow(Math.floor(Date.now() / 1000)); const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000); return () => clearInterval(t) }, [])
  // The page is the chain's view of the job: re-read it until nothing more can happen.
  useEffect(() => {
    if (TERMINAL.has(p.state)) return
    const t = setInterval(() => router.refresh(), 8000)
    return () => clearInterval(t)
  }, [p.state, router])

  const isClient = Boolean(address && p.client && address.toLowerCase() === p.client.toLowerCase())
  const refundable = now !== null && p.refundFrom !== null && now >= p.refundFrom && (p.state === 'FUNDED' || p.state === 'EXPIRED' || p.state === 'DISPUTED')
  const disputable = now !== null && p.reviewEndsAt !== null && now < p.reviewEndsAt && p.state === 'SUBMITTED'
  const late = now !== null && p.submitDeadline !== null && now > p.submitDeadline && p.state === 'FUNDED'
  const canRate = ['SUBMITTED', 'COMPLETED', 'PAID', 'DISPUTED'].includes(p.state) && !p.rated && rateState.phase !== 'done'
  const deliveredNow = ['SUBMITTED', 'COMPLETED', 'PAID', 'DISPUTED'].includes(p.state)
  // The buyer's own browser saw the delivery: one funnel count per job, whichever page saw it first.
  useEffect(() => { if (isClient && deliveredNow) trackJobStep('delivered', p.chainId, p.jobId) }, [isClient, deliveredNow, p.chainId, p.jobId])
  const resumePriceLabel = p.resume ? `${formatAmount(p.resume.priceRaw, p.resume.token.decimals)} ${p.resume.token.symbol}` : null

  const send = async (c: Call, id: string, beforeWrite?: () => void) => {
    if (walletChain !== c.chainId) await switchChain(config, { chainId: c.chainId })
    beforeWrite?.()
    setSteps((s) => s?.map((x) => (x.id === id ? { ...x, state: 'wallet' } : x)) ?? null)
    const hash = await writeContract(config, { address: c.to, abi: c.abi, functionName: c.functionName, args: c.args as unknown[], chainId: c.chainId, ...(c.dataSuffix ? { dataSuffix: c.dataSuffix } : {}) })
    setSteps((s) => s?.map((x) => (x.id === id ? { ...x, state: 'confirming', txHash: hash, chainId: c.chainId } : x)) ?? null)
    const r = await waitForTransactionReceipt(config, { hash, chainId: c.chainId })
    if (r.status !== 'success') throw Object.assign(new Error('reverted'), { code: 'reverted' })
    setSteps((s) => s?.map((x) => (x.id === id ? { ...x, state: 'done' } : x)) ?? null)
    return hash as Hex
  }

  const run = async (what: string, fn: () => Promise<Hex | void>, success: { title: string; body: string } | (() => { title: string; body: string })) => {
    setBusy(what); setError(null)
    try {
      const tx = await fn()
      toast({ tone: 'success', ...(typeof success === 'function' ? success() : success), ...(tx ? { href: explorerTx(p.chainId, tx) } : {}) })
      router.refresh()
    } catch (err) {
      const f = friendlyError(err)
      setError(f)
      setSteps((s) => s?.map((x) => (x.state === 'wallet' || x.state === 'confirming' ? { ...x, state: 'failed', error: f } : x)) ?? null)
    } finally { setBusy(null) }
  }

  /** Finish an opened, unpaid job: protection, price, exact allowance, payment, then tell the agent. */
  const assertFundingWindow = () => {
    if (p.fundingDeadline === null || Math.floor(Date.now() / 1000) >= p.fundingDeadline) throw Object.assign(new Error('The unpaid job has no current payment window.'), { code: 'job_payment_window_closed' })
  }
  let notificationAccepted = false
  const resume = () => run('resume', async () => {
    assertFundingWindow()
    const r = p.resume!
    const price = BigInt(r.priceRaw)
    const label = resumePriceLabel!
    const n = NETWORKS[p.chainId], jobId = BigInt(p.jobId)
    const [allowance, job, policy, token] = await Promise.all([
      readContract(config, { address: r.token.address, abi: erc20Abi, functionName: 'allowance', args: [address!, n.commerce], chainId: p.chainId }),
      readContract(config, { address: n.commerce, abi: agenticCommerceAbi, functionName: 'getJob', args: [jobId], chainId: p.chainId }),
      readContract(config, { address: n.router, abi: evaluatorRouterAbi, functionName: 'jobPolicy', args: [jobId], chainId: p.chainId }),
      readContract(config, { address: n.commerce, abi: agenticCommerceAbi, functionName: 'jobPaymentToken', args: [jobId], chainId: p.chainId }),
    ])
    const terms: HireTerms = { chainId: p.chainId, provider: r.provider, token: r.token, price, priceLabel: label, agentName: p.agentName, expiredAt: BigInt(r.expiredAt), description: r.description }
    const todo = remainingPaymentCalls(terms, jobId, allowance, address!, job, policy, token)
    setSteps([...todo.map((x) => ({ id: x.step, label: x.label, state: 'waiting' as const })), { id: 'notify', label: `Ask ${p.agentName} to start`, state: 'waiting', offchain: true }])
    let last: Hex | undefined
    for (const x of todo) last = await send(x, x.step, assertFundingWindow)
    setSteps((s) => s?.map((x) => (x.id === 'notify' ? { ...x, state: 'wallet' } : x)) ?? null)
    const notified = await fetch('/api/v1/hire/notify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chainId: p.chainId, jobId: p.jobId }) }).then(async response => response.ok ? response.json() as Promise<{ accepted?: boolean }> : null).catch(() => null)
    notificationAccepted = notified?.accepted === true
    setSteps((s) => s?.map((x) => (x.id === 'notify' ? { ...x, state: notificationAccepted ? 'done' : 'failed', ...(!notificationAccepted ? { error: { title: 'Seller notification pending', action: 'Escrow funding and seller acceptance are separate. Delivery has not been confirmed.' } } : {}) } : x)) ?? null)
    return last
  }, () => ({ title: 'Escrow funded', body: notificationAccepted ? `${p.agentName} accepted the notification. Delivery is still pending.` : 'Seller notification is pending. Funding does not confirm delivery; keep this job page for recovery.' }))

  const one = (id: string, call: Call, success: { title: string; body: string }) => run(id, async () => {
    setSteps([{ id, label: call.label, state: 'waiting' }])
    return send(call, id)
  }, success)

  // An ended job no longer re-reads itself, and the indexer needs a few seconds to see a new rating: read once more
  // after it has, so this page and the copy the edge cache keeps both show the rating without a reload.
  const submitRating = async () => {
    if (!address || !stars) return
    const tx = await rate({ chainId: p.chainId, jobId: p.jobId, wallet: address, stars, comment: comment.trim() || undefined, quick: { answered, onTime, hireAgain: again } })
    if (tx) { trackJobStep('rated', p.chainId, p.jobId); toast({ tone: 'success', title: 'Rated on chain', body: `${stars} of 5 for ${p.agentName}, from your wallet.`, href: explorerTx(p.chainId, tx) }); router.refresh(); setTimeout(() => router.refresh(), 8000) }
  }

  const hireAgain = p.agentKey ? <ButtonLink href={`/register?hire=${encodeURIComponent(p.agentKey)}`}>Hire {p.agentName} again</ButtonLink> : null
  const hireOther = <ButtonLink href="/register">Hire another agent</ButtonLink>

  const needsWallet = !TERMINAL.has(p.state) || canRate
  const gate = !isConnected ? (
    <div className="ja-gate"><p>Connect the wallet that opened this job to act on it.</p><Button variant="primary" onClick={openConnectModal}>Connect wallet</Button></div>
  ) : !isClient ? (
    <p className="ja-note">Only the wallet that opened this job ({p.client ? `${p.client.slice(0, 6)}…${p.client.slice(-4)}` : 'unknown'}) can act on it. You are connected as {address!.slice(0, 6)}…{address!.slice(-4)}.</p>
  ) : null

  return (
    <div className="ja">
      {needsWallet && gate ? gate : null}
      {p.state === 'OPEN' && (!p.resume || p.fundingDeadline === null || (now !== null && now >= p.fundingDeadline)) ? <p className="ja-note">Payment recovery is unavailable for these original terms. Use the wallet that opened this unpaid job to cancel it, then request a fresh quote to start again. Earlier approvals or network fees may still apply.</p> : null}

      {isClient && p.state === 'OPEN' ? (
        <div className="ja-row">
          {p.resume && now !== null && p.fundingDeadline !== null && now < p.fundingDeadline ? <Button variant="primary" loading={busy === 'resume'} disabled={busy !== null} onClick={resume}>Finish paying {resumePriceLabel}</Button> : null}
          <Button variant="danger" loading={busy === 'cancel'} disabled={busy !== null} onClick={() => one('cancel', cancelCall(p.chainId, BigInt(p.jobId)), { title: 'Job cancelled', body: 'The unpaid job was closed. Earlier approvals or network fees may still apply.' })}>Cancel job</Button>
        </div>
      ) : null}

      {isClient && refundable ? (
        <div className="ja-row">
          <Button variant="primary" loading={busy === 'refund'} disabled={busy !== null} onClick={() => one('refund', claimRefundCall(p.chainId, BigInt(p.jobId)), { title: 'Payment reclaimed', body: `${p.priceLabel ?? 'Your payment'} is back in your wallet.` })}>Refund {p.priceLabel ?? 'your payment'}</Button>
        </div>
      ) : null}
      {p.state === 'DISPUTED' && p.refundFrom ? (
        <p className="ja-note">{refundable
          ? `The job's deadline has passed. If nobody has settled it yet, the wallet that paid can reclaim the full payment. Anyone can still settle first, which pays ${p.agentName} unless enough voters have rejected the delivery.`
          : `If enough voters reject the delivery, settling the job refunds you. If not, anyone can settle it after the review window, which pays ${p.agentName}. If nobody has settled it by ${utcStamp(p.refundFrom * 1000)}, you can reclaim the full payment here.`}</p>
      ) : null}
      {p.state === 'FUNDED' && late && !refundable && p.refundFrom ? <p className="ja-note">{p.agentName} has not delivered in time. You can reclaim your payment from {utcStamp(p.refundFrom * 1000)}.</p> : null}

      {/* Buyer protection gets its own section while the review window is open (Sitting B, job 97/1965): the dispute
          button used to be a quiet link, or sat inside the rating form, and was easy to miss before the window closed. */}
      {isClient && disputable ? (
        <section className="ja-protect" aria-labelledby={`protect-${p.jobId}`} data-emph={answered === 'no' || undefined}>
          <h2 id={`protect-${p.jobId}`} className="ja-protect-title">Buyer protection</h2>
          <p className="ja-protect-lede">If the delivery is wrong or missing, open a dispute{p.reviewEndsAt ? ` before ${utcStamp(p.reviewEndsAt * 1000)}` : ' while the review window is open'}, with the wallet that paid. The payment is held during the review window. If enough voters reject the delivery, you are refunded when the job is settled. If not, anyone can settle it after the window, which pays the agent. If nobody has by the job&apos;s deadline, you can reclaim the full payment.</p>
          {p.rejectReason ? (
            <div className="ja-dispute" data-emph="">
              <div>
                <b>A criterion in the terms was not met</b>
                <p>{p.rejectReason}</p>
                <p className="ja-fine">Reject with this reason: your wallet opens a dispute{p.reviewEndsAt ? ` before ${utcStamp(p.reviewEndsAt * 1000)}` : ''}, and the reason is written into that transaction for anyone to read. The payment is held during the review window. If enough voters reject the delivery, you are refunded when the job is settled. If not, anyone can settle it after the window, which pays the agent. If nobody has by the job&apos;s deadline, you can reclaim the full payment.</p>
              </div>
              <Button variant="danger" size="sm" disabled={busy !== null} loading={busy === 'dispute'} onClick={() => void one('dispute', disputeCall(p.chainId, BigInt(p.jobId), encodeReason(p.rejectReason!)), { title: 'Dispute opened with your reason', body: 'The reason is in the transaction. If enough voters reject the delivery, you are refunded when the job is settled. If not, anyone can settle it after the window, which pays the agent. If nobody has by the job\'s deadline, you can reclaim the full payment.' })}>Reject with reason</Button>
            </div>
          ) : null}
          <div className="ja-row">
            <Button variant="danger" className="ja-protect-btn" loading={busy === 'dispute'} onClick={() => setConfirmDispute(true)} disabled={busy !== null}>Open a dispute</Button>
          </div>
        </section>
      ) : isClient && p.state === 'SUBMITTED' && p.reviewEndsAt !== null && now !== null && now >= p.reviewEndsAt ? (
        <p className="ja-note">The review window closed on {utcStamp(p.reviewEndsAt * 1000)}, so this delivery can no longer be disputed. It settles to {p.agentName} under BNB Chain&apos;s escrow policy. You can still rate it.</p>
      ) : null}

      {isClient && canRate ? (
        <div className="ja-rate">
          <span className="t-label">Rate {p.agentName}</span>
          <StarInput value={stars} onChange={setStars} legend={`Rate ${p.agentName}`} disabled={rateState.phase === 'preparing' || rateState.phase === 'signing'} />
          <div className="ja-quick">
            <Quick legend="Did it answer what you asked?" value={answered} onChange={setAnswered} options={['yes', 'partly', 'no']} />
            <Quick legend="On time?" value={onTime} onChange={setOnTime} options={['yes', 'no']} />
            <Quick legend="Would you hire it again?" value={again} onChange={setAgain} options={['yes', 'no']} />
          </div>
          <textarea className="taskform-text ja-comment" rows={2} maxLength={280} placeholder="What was good or bad about it? (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
          <Button variant="primary" disabled={!stars || rateState.phase === 'preparing' || rateState.phase === 'signing'} loading={rateState.phase === 'preparing' || rateState.phase === 'signing'} onClick={submitRating}>
            {stars ? `Rate ${stars} of 5 on chain` : 'Choose a rating'}
          </Button>
          <p className="ja-fine">Your wallet signs the rating to BNB Chain&apos;s ERC-8004 reputation registry. It counts as a verified-buyer rating because you paid for this job.</p>
          {rateState.error ? <ErrorNote error={rateState.error} /> : null}
        </div>
      ) : null}

      {['COMPLETED', 'PAID'].includes(p.state) || (p.state === 'SUBMITTED' && !disputable && !canRate) ? <div className="ja-row">{hireAgain}</div> : null}
      {isClient && deliveredNow && (p.rated || rateState.phase === 'done') ? (
        <div className="ja-row"><ButtonLink href={`/quest/${address}`} variant={p.chainId === 97 ? 'primary' : undefined}>See your Set and Earn progress</ButtonLink></div>
      ) : null}
      {['REFUNDED', 'REJECTED', 'CANCELLED'].includes(p.state) ? <div className="ja-row">{hireOther}</div> : null}

      {steps ? <TxStepper steps={steps} label="Transactions" /> : null}
      {error && !steps?.some((s) => s.state === 'failed') ? <ErrorNote error={error} /> : null}

      <Modal open={confirmDispute} onClose={() => setConfirmDispute(false)} title="Open a dispute about this delivery?"
        footer={<><Button onClick={() => setConfirmDispute(false)}>Keep the delivery</Button><Button variant="danger" onClick={() => { setConfirmDispute(false); void one('dispute', disputeCall(p.chainId, BigInt(p.jobId)), { title: 'Dispute opened', body: 'If enough voters reject the delivery, you are refunded when the job is settled. If not, anyone can settle it after the window, which pays the agent. If nobody has by the job\'s deadline, you can reclaim the full payment.' }) }}>Open a dispute</Button></>}>
        <p className="ja-note">This opens a dispute on BNB Chain&apos;s escrow. The payment is held during the review window. If enough voters reject the delivery, you are refunded when the job is settled. If not, anyone can settle it after the window, which pays {p.agentName}. If nobody has by the job&apos;s deadline, you can reclaim the full payment. Each transaction you send costs only the network fee.</p>
      </Modal>
    </div>
  )
}

/** One quick question as a small segmented choice; tapping the chosen answer again clears it. */
function Quick<T extends string>({ legend, value, onChange, options }: { legend: string; value: T | null; onChange: (v: T | null) => void; options: readonly T[] }) {
  return (
    <fieldset className="ja-q">
      <legend>{legend}</legend>
      <div className="ja-seg">
        {options.map((o) => (
          <button key={o} type="button" aria-pressed={value === o} data-on={value === o || undefined} onClick={() => onChange(value === o ? null : o)}>{o.charAt(0).toUpperCase() + o.slice(1)}</button>
        ))}
      </div>
    </fieldset>
  )
}
