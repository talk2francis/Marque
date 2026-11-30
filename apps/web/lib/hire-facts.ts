import type { MarketRow } from './marketplace'
import { WARRANT_DAYS } from './standing'

/**
 * The three facts the hire sheet shows side by side before payment (04.1): is the identity registered, what did the
 * latest scoped test say and how old is it, and has the agent delivered paid work. Kept apart on purpose: a registration
 * is not a test result, and a test result is not a delivery record.
 */
export interface HireFacts {
  registered: { chainId: number; tokenId: string | null }
  tested: {
    state: 'warranted' | 'checked' | 'failed' | 'stale' | 'untested' | 'unknown'
    at: string | null
    testId: string | null
    onMainnet: boolean
  }
  /** A spot check agreed with the chain. Shown after a failed or old test, never instead of it. */
  spotCheckedAt: string | null
  delivered: { funded: number; delivered: number; refunded: number; outsideDelivered: number } | null
  pulled: string | null
  /** No current full pass (even with a spot check), or pulled: the buyer must confirm before paying. */
  needsAck: boolean
}

type Row = Pick<MarketRow, 'agentId' | 'tokenId' | 'warrant' | 'standing' | 'track'>

/** Postgres timestamps ("2026-11-28 22:48:28.11+01") are not ISO; Safari cannot parse them. Normalise on the server. */
const iso = (x: string | null | undefined): string | null => {
  if (!x) return null
  const t = Date.parse(x)
  if (Number.isFinite(t)) return new Date(t).toISOString()
  const fixed = Date.parse(x.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'))
  return Number.isFinite(fixed) ? new Date(fixed).toISOString() : null
}

export function hireFacts(row: Row | null, chainId: number, tokenId: string | null): HireFacts {
  if (!row) return { registered: { chainId, tokenId }, tested: { state: 'unknown', at: null, testId: null, onMainnet: false }, spotCheckedAt: null, delivered: null, pulled: null, needsAck: true }
  const s = row.standing
  let tested: HireFacts['tested']
  if (s?.warranted) tested = { state: 'warranted', at: iso(s.warranted.at), testId: s.warranted.testId, onMainnet: s.warranted.onMainnet }
  // A failed or old test comes before a spot check, so the check cannot hide it.
  else if (row.warrant.status === 'failed') tested = { state: 'failed', at: iso(row.warrant.date), testId: row.warrant.testId, onMainnet: false }
  else if (row.warrant.date) tested = { state: 'stale', at: iso(row.warrant.date), testId: row.warrant.testId, onMainnet: false }
  else if (s?.checked) tested = { state: 'checked', at: iso(s.checked.at), testId: s.checked.via === 'test' ? s.checked.ref : null, onMainnet: s.checked.onMainnet }
  else tested = { state: 'untested', at: null, testId: null, onMainnet: false }
  const j = row.track?.jobs
  const delivered = j ? { funded: j.funded, delivered: j.delivered, refunded: j.refunded, outsideDelivered: j.outsideDelivered ?? 0 } : null
  const pulled = s?.pulled?.text ?? null
  return {
    registered: { chainId, tokenId: row.tokenId ?? tokenId },
    tested,
    spotCheckedAt: (tested.state === 'failed' || tested.state === 'stale') && s?.checked ? iso(s.checked.at) : null,
    delivered,
    pulled,
    needsAck: pulled !== null || tested.state !== 'warranted',
  }
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** One line per fact, in the sheet's words. */
export function factLines(f: HireFacts): { registered: string; tested: string; delivered: string } {
  const net = f.registered.chainId === 97 ? 'BSC testnet' : 'BSC mainnet'
  const registered = `ERC-8004 identity${f.registered.tokenId ? ` #${f.registered.tokenId}` : ''} on ${net}. A registration proves the identity exists, not that it works.`
  const where = f.tested.onMainnet ? ', earned by its mainnet identity' : ''
  const tested = {
    warranted: () => `Passed its category's published test${f.tested.testId ? ` (${f.tested.testId})` : ''} on ${day(f.tested.at!)}${where}. A pass counts for ${WARRANT_DAYS} days.`,
    checked: () => `An answer it gave on ${day(f.tested.at!)} agreed with the chain${where}. That is a spot check, not its category's full test.`,
    failed: () => `Failed its latest test${f.tested.testId ? ` (${f.tested.testId})` : ''}${f.tested.at ? ` on ${day(f.tested.at)}` : ''}, with no passing result since.`,
    stale: () => `Its last test result is from ${day(f.tested.at!)}, too old to count.`,
    untested: () => 'Never tested by Marque.',
    unknown: () => 'Test status could not be read just now.',
  }[f.tested.state]() + (f.spotCheckedAt ? ` Separately, an answer it gave on ${day(f.spotCheckedAt)} agreed with the chain. That is a spot check, not its category's full test.` : '')
  const d = f.delivered
  const delivered = !d ? 'Delivery record could not be read just now.'
    : d.funded === 0 ? 'No paid jobs yet.'
      : `${d.delivered} of ${d.funded} paid jobs delivered${d.refunded ? `, ${d.refunded} refunded` : ''}${d.outsideDelivered ? `; ${d.outsideDelivered} delivered to buyers outside the team` : ''}.`
  return { registered, tested, delivered }
}

/** The words beside the confirmation box. Only shown when needsAck is true, or when the facts could not be read. */
export function ackText(f: HireFacts | null | undefined, name: string): string {
  const pulled = f?.pulled ? ' It is also off the Ready list.' : ''
  if (f?.tested.state === 'warranted') return `${name} is off the Ready list. I understand I may lose the payment if the answer is wrong.`
  const why = !f || f.tested.state === 'unknown' ? `${name}'s test status could not be read.`
    : f.tested.state === 'failed' ? `${name} failed its latest test.`
      : f.tested.state === 'stale' ? `${name}'s last test result is too old to count.`
        : f.tested.state === 'checked' ? `${name} has had a spot check, but has no current full test pass.`
          : `${name} has not been tested by Marque.`
  return `${why}${pulled} I understand there is no current passing result, and I may lose the payment if the answer is wrong.`
}
