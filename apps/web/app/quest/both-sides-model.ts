import { CAMPAIGN, marketplaceName } from '@marque/commerce/rules'
import {
  capital, categoryWord, closeAt, clockLabel, dayLabel, DELIVERED_NOT_COMPLETED, listWords, networkWord, numberWord, ordinal, windowLabel,
} from './both-sides-copy'
import { referenceAgentByToken } from '../../lib/reference-agents'

/**
 * Set and Earn "Both sides" (UI pack 5.3), as a pure model: the board for one wallet, from the quest projection
 * (`questFor`) plus a few read-only extras (prices, avatars, the chosen agent's own hires). The server page and the
 * browser board render the same model, and the tests check every case without a database.
 */

/* ---------------------------------------------------------------------------------------------- input */

/** The parts of `QuestResult` the board reads (the record's quest files have the same shape). */
export interface BoardHire {
  chainId: number
  jobId: string
  fundedAt: string | null
  createdAt: string | null
  provider: string
  agent: { chainId: number; tokenId: string | null; name: string | null; key: string; shared: number; category: string | null }
  marketplace: string | null
  marketplaceName: string | null
  status: string
  counts: boolean
  reason: string | null
}
export interface BoardCheck { state: string; reason: string; [k: string]: unknown }
export interface BoardAgent { chainId: number; tokenId: string; name: string | null; agentWallet?: string | null; checks: Record<string, BoardCheck>; observed: number }
export interface BoardQuest {
  address: string
  observedAt: string
  excluded: { team: boolean; reason: string | null }
  hire: {
    status: string
    distinctAgents: number
    required: { agents: number; marketplaces: number }
    marketplaces: { named: string[]; notRecorded: number }
    hires: BoardHire[]
  }
  build: { agents: BoardAgent[]; more: number }
}

/** A job the wallet made: its price when the token is known, and whether it completed in the window. */
export interface JobExtra { price: string | null; completedInWindow: boolean }
/** A hired agent's picture and whether it is a Marque reference agent. */
export interface AgentExtra { id: string; imageUrl: string | null; reference: boolean }
/**
 * A job of the chosen agent paid by a wallet other than its owner and agent wallet, in the window. `buyer` is an
 * ordinal per paying wallet (the address itself is not sent to the page).
 */
export interface ReceivedHire { chainId: number; jobId: string; buyer: number; at: string; status: number; completedInWindow: boolean; price: string | null }
export interface BoardExtras {
  jobs: Record<string, JobExtra>
  agents: Record<string, AgentExtra>
  /** Null when the chosen agent's hires could not be read (or there is no agent). */
  received: ReceivedHire[] | null
  receivedMore: boolean
  /** Agents on the Set and Earn shelf (built during the campaign), by `chainId:tokenId`, with their other wallets. */
  shelf: Record<string, number>
}
export const NO_EXTRAS: BoardExtras = { jobs: {}, agents: {}, received: null, receivedMore: false, shelf: {} }

/* --------------------------------------------------------------------------------------------- output */

export type VerdictCase = 'both' | 'hiring_met' | 'build_met' | 'likely' | 'neither' | 'no_agent' | 'team'
export interface Verdict { kind: VerdictCase; lead: string; em: string; line: string | null; forge: boolean }

export type Tone = 'ok' | 'no' | 'plain'
export interface Status { word: string; tone: Tone }

export interface MadeCard {
  side: 'left'
  key: string
  name: string
  avatarId: string
  imageUrl: string | null
  reference: boolean
  status: Status
  line: string
  market: string
  price: string | null
  receipt: string
  out: boolean
  /** "Also counted for its builder": the hired agent's count of other wallets with a completed hire. */
  builderWallets: number | null
}
export interface ReceivedCard {
  side: 'right'
  key: string
  ordinal: number | null
  title: string
  status: Status
  line: string
  network: string
  price: string | null
  receipt: string
  out: boolean
}
export interface MissingCard { side: 'left' | 'right'; ordinal: number; title: string; line: string | null }

export type SpineRow =
  | { kind: 'event'; key: string; at: string; date: string; node: 'on' | 'out'; card: MadeCard | ReceivedCard }
  | { kind: 'close'; key: 'close'; date: 'Close'; node: 'on' | 'miss'; left: MissingCard[]; right: MissingCard[] }

export interface BuildRow { key: string; title: string; reason: string; state: string; word: string; tone: Tone | 'unseen' }

export interface BoardModel {
  address: string
  short: string
  readLine: string
  verdict: Verdict
  left: { title: string; sub: string; count: number | null }
  right: { title: string; sub: string; count: number | null; agentName: string | null }
  agents: Array<{ key: string; label: string; selected: boolean }>
  rows: SpineRow[]
  notes: string[]
  foot: { marketsTitle: string; marketsLine: string; build: BuildRow[] | null }
}

/* ---------------------------------------------------------------------------------------------- rules */

/**
 * The same test as `completedDuringCampaign` in packages/commerce/src/campaign-window.ts (funded and completed inside
 * the window, completion after funding), which the package does not export; a test holds the two together.
 */
export function completedInWindow(fundedAt: string | null, completedAt: string | null): boolean {
  if (!fundedAt || !completedAt) return false
  const start = Date.parse(CAMPAIGN.start), end = Date.parse(CAMPAIGN.end)
  const funded = Date.parse(fundedAt), completed = Date.parse(completedAt)
  return Number.isFinite(funded) && Number.isFinite(completed) && funded >= start && funded <= end && completed >= funded && completed <= end
}

export const shortAddress = (a: string): string => `${a.slice(0, 6)}…${a.slice(-4)}`
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
export const agentKey = (a: Pick<BoardAgent, 'chainId' | 'tokenId'>): string => `${a.chainId}:${a.tokenId}`
/**
 * One agent, one name (invariant 18): a Marque reference agent is named from the reference list on both networks,
 * never by its token id (live 20 Dec 2026 the board read "Agent #341555" where every other page says Sluicegate).
 */
export function agentName(chainId: number, tokenId: string | null | undefined, name: string | null | undefined): string | null {
  const ref = tokenId ? referenceAgentByToken(`${chainId}:registry:${tokenId}`) : undefined
  if (ref) return ref.name
  return name?.trim() || (tokenId ? `Agent #${tokenId}` : null)
}
export const agentLabel = (a: Pick<BoardAgent, 'name' | 'tokenId' | 'chainId'>): string => agentName(a.chainId, a.tokenId, a.name) ?? `Agent #${a.tokenId}`

/** The agent the right side follows: the one asked for, else the one with the most checks observed. */
export function pickAgent(q: BoardQuest, wanted?: string | null): BoardAgent | null {
  const list = q.build.agents
  if (!list.length) return null
  if (wanted) {
    const hit = list.find((a) => agentKey(a) === wanted)
    if (hit) return hit
  }
  return list.reduce((best, a) => (a.observed > best.observed ? a : best), list[0]!)
}

/** Independent outside wallets that completed a hire of the agent, as the build check counted them. */
export const outsideCount = (a: BoardAgent | null): number => (a ? num(a.checks['hires']?.['independent']) : 0)
const buildMet = (a: BoardAgent | null): boolean => a?.checks['hires']?.state === 'observed'

const LINE_ESCROW = 'BNB Chain decides who qualifies; this is what the escrow shows.'
const LINE_NOT_BOTH = 'So this wallet did not meet both sides when the window closed.'

/** Why the hiring side is short, in one clause. */
function hiringShort(q: BoardQuest): { full: string; part: string } {
  const n = q.hire.distinctAgents
  const need = q.hire.required
  if (n >= need.agents) {
    const named = q.hire.marketplaces.named.length
    const where = named === 0 ? 'on no recorded marketplace' : `on ${numberWord(named)} marketplace${named === 1 ? '' : 's'}`
    return { full: `You hired ${where}; ${numberWord(need.marketplaces)} were needed.`, part: `You hired ${where}` }
  }
  return { full: `You hired ${n} of ${need.agents} agents.`, part: `You hired ${n} of ${need.agents}` }
}

/** The verdict table (UI pack 5.3 item 2), from `hire.status` and the chosen agent's `checks.hires`. */
export function verdictFor(q: BoardQuest, agent: BoardAgent | null): Verdict {
  if (q.excluded.team) return { kind: 'team', lead: 'A published Marque team wallet.', em: 'Its activity is shown, never counted.', line: null, forge: false }
  const status = q.hire.status
  const short = hiringShort(q)
  const notRecorded = q.hire.marketplaces.notRecorded
  const likelyEm = notRecorded > 1 ? `${capital(numberWord(notRecorded))} hires' marketplaces are not recorded here.` : "One hire's marketplace is not recorded here."
  if (!agent) {
    const lead = status === 'met' ? 'Hiring side met.' : status === 'likely' ? 'Hiring side likely met.' : short.full
    return { kind: 'no_agent', lead, em: 'This wallet owns no agent, so the other side is empty.', line: 'Build one in Agent Forge.', forge: true }
  }
  const m = outsideCount(agent)
  const built = buildMet(agent)
  if (status === 'likely') return { kind: 'likely', lead: 'Hiring side likely met.', em: likelyEm, line: 'Marketplaces with their own contracts are not visible to Marque.', forge: false }
  if (status === 'met' && built) return { kind: 'both', lead: 'Both sides met.', em: 'Three hires made and three outside buyers, on the record.', line: LINE_ESCROW, forge: false }
  if (status === 'met') return { kind: 'hiring_met', lead: 'Hiring side met.', em: `Your agent needed three outside buyers and got ${numberWord(m)}.`, line: LINE_NOT_BOTH, forge: false }
  if (built) return { kind: 'build_met', lead: 'Your agent was hired by three.', em: short.full, line: LINE_NOT_BOTH, forge: false }
  return { kind: 'neither', lead: 'Neither side met.', em: `${short.part}, and your agent was hired by ${m} of ${CAMPAIGN.build.hires}.`, line: LINE_NOT_BOTH, forge: false }
}

/** Left status words: settled, delivered, funded (UI pack 5.3 item 4). */
export function madeStatus(h: BoardHire, team: boolean): Status {
  const word = h.status === 'COMPLETED' ? 'Settled'
    : h.status === 'SUBMITTED' ? 'Delivered, not settled'
      : h.status === 'REJECTED' ? 'Delivered, then rejected'
        : h.status === 'OPEN' ? 'Not funded'
          : 'Funded, not delivered'
  if (team) return { word, tone: 'plain' }
  if (!h.counts) return { word: 'Not counted', tone: 'no' }
  return { word, tone: 'ok' }
}

/** Why a job of the agent did not count, in plain words; null when it counts. */
export function receivedReason(r: ReceivedHire): string | null {
  if (r.status === 3 && r.completedInWindow) return null
  if (r.status === 2 || r.status === 3) return DELIVERED_NOT_COMPLETED
  if (r.status === 4) return 'The buyer rejected the delivery, so it does not count.'
  if (r.status === 0) return 'Recorded, not funded. It does not count.'
  return 'It never delivered, so it does not count.'
}

const receipt = (chainId: number, jobId: string) => `/jobs/${chainId}/${jobId}`
const madeAt = (h: BoardHire): string | null => h.fundedAt ?? h.createdAt

function madeCard(h: BoardHire, x: BoardExtras, team: boolean): MadeCard {
  const key = `${h.chainId}:${h.jobId}`
  const agentKeyOf = h.agent.tokenId ? `${h.chainId}:${h.agent.tokenId}` : null
  const info = agentKeyOf ? x.agents[agentKeyOf] ?? null : null
  const job = x.jobs[key] ?? null
  const shelf = agentKeyOf ? x.shelf[agentKeyOf] : undefined
  const status = madeStatus(h, team)
  const parts = [categoryWord(h.agent.category), networkWord(h.chainId)].filter((p): p is string => Boolean(p))
  const kind = info?.reference ? 'Marque reference agent' : shelf !== undefined ? 'Built during Set and Earn' : null
  const out = !team && !h.counts
  const line = out
    ? `${parts.join(', ')}. ${h.reason ?? 'It does not count.'}`
    : [...parts, ...(kind ? [kind] : [])].join(', ')
  return {
    side: 'left', key,
    name: agentName(h.chainId, h.agent.tokenId, h.agent.name) ?? 'Agent not identified',
    avatarId: info?.id ?? (h.agent.tokenId ? `${h.chainId}:${h.agent.tokenId}` : `${h.chainId}:wallet:${h.provider}`),
    imageUrl: info?.imageUrl ?? null, reference: info?.reference ?? false,
    status, line,
    market: h.marketplaceName ?? (h.marketplace ? marketplaceName(h.marketplace) : null) ?? '',
    price: job?.price ?? null,
    receipt: receipt(h.chainId, h.jobId),
    out,
    builderWallets: !team && h.counts && job?.completedInWindow && shelf !== undefined && shelf > 0 ? shelf : null,
  }
}

/**
 * The right side: each job of the chosen agent in date order. A paying wallet counts once, the first time it completed
 * a hire in the window; it is numbered "Outside wallet N". When the build check left out some of those wallets because
 * the builder funded them, the cards cannot say which, so they say how many instead of showing a tick.
 */
function receivedCards(list: ReceivedHire[], agent: BoardAgent, team: boolean): Array<{ at: string; card: ReceivedCard }> {
  const independent = outsideCount(agent)
  const checked = agent.checks['hires']?.['method'] === 'token_and_bnb_transfers_checked'
  const counted = new Map<number, number>()
  for (const r of list) if (receivedReason(r) === null && !counted.has(r.buyer)) counted.set(r.buyer, counted.size + 1)
  const funded = Math.max(0, counted.size - independent)
  const seen = new Set<number>()
  return list.map((r) => {
    let reason = receivedReason(r)
    if (reason === null && seen.has(r.buyer)) reason = 'Same wallet as an earlier hire, so it counts once.'
    if (reason === null) seen.add(r.buyer)
    const n = reason === null ? counted.get(r.buyer) ?? null : null
    const fundingLine = funded > 0
      ? `This wallet funded ${funded} of the ${counted.size} buyers shown, so ${independent} count. Marque cannot show which here.`
      : checked ? 'No funding from this wallet found on chain. BNB Chain checks ownership.' : 'Funding was not checked just now.'
    const status: Status = reason !== null ? { word: 'Not counted', tone: team ? 'plain' : 'no' }
      : { word: 'Settled', tone: team || funded > 0 ? 'plain' : 'ok' }
    return {
      at: r.at,
      card: {
        side: 'right', key: `${r.chainId}:${r.jobId}`, ordinal: n,
        title: n !== null ? `Outside wallet ${n}` : 'Outside wallet',
        status,
        line: reason ?? fundingLine,
        network: networkWord(r.chainId), price: r.price, receipt: receipt(r.chainId, r.jobId),
        out: reason !== null,
      },
    }
  })
}

function marketsFoot(q: BoardQuest): { marketsTitle: string; marketsLine: string } {
  const named = q.hire.marketplaces.named
  const names = named.map((d) => marketplaceName(d) ?? d)
  const need = q.hire.required.marketplaces
  const title = names.length ? `Marketplaces: ${listWords(names)}` : 'Marketplaces: none recorded'
  const parts = [`${capital(numberWord(named.length))} where ${numberWord(need)} ${need === 1 ? 'was' : 'were'} needed.`]
  const nr = q.hire.marketplaces.notRecorded
  if (nr) parts.push(`${capital(numberWord(nr))} counted ${nr === 1 ? 'hire names' : 'hires name'} no marketplace.`)
  if (q.excluded.team) parts.push('A team wallet: shown, never counted.')
  else if (q.hire.status === 'met') {
    const day = metOn(q)
    if (day) parts.push(`The hiring side was met on ${day}.`)
  }
  return { marketsTitle: title, marketsLine: parts.join(' ') }
}

/** The day the counted hires first reached the required agents and marketplaces. */
export function metOn(q: BoardQuest): string | null {
  const counted = q.hire.hires.filter((h) => h.counts && madeAt(h)).sort((a, b) => Date.parse(madeAt(a)!) - Date.parse(madeAt(b)!))
  const agents = new Set<string>()
  const markets = new Set<string>()
  for (const h of counted) {
    agents.add(h.agent.key)
    if (h.marketplace) markets.add(h.marketplace)
    if (agents.size >= q.hire.required.agents && markets.size >= q.hire.required.marketplaces) return dayLabel(madeAt(h)!)
  }
  return null
}

const BUILD_ROWS: Array<{ key: string; title: string }> = [
  { key: 'registered', title: 'Registered from this wallet and listed' },
  { key: 'card', title: 'Its agent card says what it does' },
  { key: 'probes', title: 'It answers when called' },
  { key: 'actions', title: `${capital(numberWord(CAMPAIGN.build.actions))} on-chain actions on ${numberWord(CAMPAIGN.build.days)} separate days` },
  { key: 'category', title: 'Its actions match its category' },
  { key: 'timing', title: 'Registered after the campaign was announced' },
]

/** "The rest of the build": every build check except hires, each with the check's own reason. */
export function buildRows(a: BoardAgent, team: boolean): BuildRow[] {
  return BUILD_ROWS.flatMap(({ key, title }) => {
    let c = a.checks[key]
    if (key === 'registered') {
      const reg = a.checks['registered']
      const listed = a.checks['listed']
      if (!reg) return []
      c = reg.state === 'observed' && listed ? { state: listed.state, reason: `${reg.reason} ${listed.reason}` } : reg
    }
    if (!c) return []
    const state = c.state
    if (team && state === 'observed') return [{ key, title, reason: c.reason, state, word: 'Not counted', tone: 'plain' as const }]
    const word = state === 'observed' ? (key === 'probes' ? 'Answering' : 'Met')
      : state === 'not_yet' ? 'Not met'
        : state === 'declared' ? 'Declared'
          : state === 'excluded' ? 'Not counted' : 'Not visible here'
    const tone: BuildRow['tone'] = state === 'observed' ? 'ok' : state === 'not_yet' ? 'no' : state === 'not_observable' ? 'unseen' : 'plain'
    return [{ key, title, reason: c.reason, state, word, tone }]
  })
}

/** The whole board for one wallet. `readAt` is when the projection was computed. */
export function boardModel(q: BoardQuest, x: BoardExtras = NO_EXTRAS, opts: { readAt?: string; agent?: string | null; stale?: boolean } = {}): BoardModel {
  const team = q.excluded.team
  const agent = pickAgent(q, opts.agent)
  const name = agent ? agentLabel(agent) : null
  const need = q.hire.required.agents
  const hires = CAMPAIGN.build.hires
  const closeMs = Date.parse(CAMPAIGN.end)

  const events: Array<{ at: string; card: MadeCard | ReceivedCard }> = []
  let afterClose = 0
  for (const h of q.hire.hires) {
    const at = madeAt(h)
    if (!at) continue
    if (Date.parse(at) > closeMs) { afterClose++; continue }
    events.push({ at, card: madeCard(h, x, team) })
  }
  if (agent && x.received) events.push(...receivedCards(x.received, agent, team))
  // One timeline: date order, made before received on the same instant, then by job.
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.card.side === b.card.side ? a.card.key.localeCompare(b.card.key) : a.card.side === 'left' ? -1 : 1))

  const madeCount = Math.min(q.hire.distinctAgents, need)
  const outside = Math.min(outsideCount(agent), hires)
  const leftMissing: MissingCard[] = team ? [] : Array.from({ length: need - madeCount }, (_, i) => ({
    side: 'left' as const, ordinal: madeCount + i + 1, title: `No ${ordinal(madeCount + i + 1)} hire`,
    line: i === 0 ? `No ${ordinal(madeCount + i + 1)} agent was hired from this wallet in the window.` : null,
  }))
  const rightMissing: MissingCard[] = team || !agent ? [] : Array.from({ length: hires - outside }, (_, i) => ({
    side: 'right' as const, ordinal: outside + i + 1, title: `No ${ordinal(outside + i + 1)} outside wallet`,
    line: i === 0 ? `None completed a hire of ${name} before ${closeAt()}.` : null,
  }))

  const rows: SpineRow[] = events.map(({ at, card }) => ({
    kind: 'event', key: `${card.side}:${card.key}`, at, date: dayLabel(at), node: card.out || team ? 'out' : 'on', card,
  }))
  rows.push({ kind: 'close', key: 'close', date: 'Close', node: leftMissing.length || rightMissing.length ? 'miss' : 'on', left: leftMissing, right: rightMissing })

  const notes: string[] = []
  if (afterClose) notes.push(`${capital(numberWord(afterClose))} ${afterClose === 1 ? 'hire was' : 'hires were'} funded after the close; ${afterClose === 1 ? 'it is' : 'they are'} not shown and ${afterClose === 1 ? 'does' : 'do'} not count.`)
  if (agent && !x.received) notes.push(`The hires of ${name} could not be read just now; the count above is the build check's own.`)
  if (agent && x.receivedMore) notes.push(`Only the first jobs of ${name} in the window are shown.`)

  return {
    address: q.address,
    short: shortAddress(q.address),
    readLine: `Read on chain ${clockLabel(opts.readAt ?? q.observedAt)} UTC${opts.stale ? ' (refresh delayed)' : ''}, window ${windowLabel()}`,
    verdict: verdictFor(q, agent),
    left: { title: 'You hired', sub: 'Three different agents, on at least two marketplaces', count: team ? null : madeCount },
    right: agent
      ? { title: `${name} was hired`, sub: 'Needs three wallets you neither own nor fund', count: team ? null : outside, agentName: name }
      : { title: 'Your agent was hired', sub: 'This wallet owns no agent', count: null, agentName: null },
    agents: q.build.agents.length > 1 ? q.build.agents.map((a) => ({ key: agentKey(a), label: agentLabel(a), selected: a === agent })) : [],
    rows,
    notes,
    foot: { ...marketsFoot(q), build: agent ? buildRows(agent, team) : null },
  }
}
