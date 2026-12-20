import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CAMPAIGN, FUNDED_STATUSES } from '@marque/commerce/rules'
import { completedDuringCampaign } from '../../../../packages/commerce/src/campaign-window'
import { CLOSE_FILES, CLOSE_RECORD } from '../../lib/close-record'
import { countNote, COUNTING, DELIVERED_NOT_COMPLETED, EXAMPLE_WALLET, notCountedRules } from './both-sides-copy'
import {
  boardModel, completedInWindow, receivedReason, verdictFor, pickAgent, NO_EXTRAS,
  type BoardExtras, type BoardQuest, type MadeCard, type ReceivedCard, type ReceivedHire,
} from './both-sides-model'
import { recordCards } from './record-figures'
import { otherSideColumns } from './other-side-model'

const EVIDENCE = new URL('../../../../docs/evidence/set-and-earn-close-2026-11-05/quest/', import.meta.url)
const CAMPAIGN_QUEST = readFileSync(new URL('../../../../packages/commerce/src/campaign-quest.ts', import.meta.url), 'utf8')

/** A wallet's quest record at the close, exactly as preserved (read only). */
function record(wallet: string): BoardQuest {
  return JSON.parse(readFileSync(new URL(`${wallet}.json`, EVIDENCE), 'utf8')) as BoardQuest
}
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

const W = {
  example: '0xb833c2ee1d6cee3933a8ab525cc4a1c8f812a6e2',
  hiringMetNoOutside: '0x7709271a7644b311ca21bb7a38a77be95c793f22',
  severalAgents: '0xbfaa69233741924ed5b9d5daa9b4bf7b84567f0a',
  bothMet: '0x15a97307caa68c24e4b5a0b83d331a6aa1ea195f',
  likelyNoAgent: '0x73809f69916fcf7ddc5bb1315fbdf96a569a5963',
  metNoAgent: '0x34d9bfa696b4775341f1b9167af578f5be292766',
  team: ['0x0d8c9ad8eebb6879fefa218f0799219bcaabe999', '0x5ac2448fc79ef8d33710b1bced5aeff90138b452', '0xda53362d304d7970db19547c52208a35c6d83c8a'],
}

const received = (over: Partial<ReceivedHire> & { jobId: string; buyer: number; at: string }): ReceivedHire =>
  ({ chainId: 97, status: 3, completedInWindow: true, price: null, ...over })
const extras = (list: ReceivedHire[]): BoardExtras => ({ ...NO_EXTRAS, received: list })

/** A synthetic wallet: the example wallet's shape with its hires and agent changed. */
function synthetic(opts: { agents: number; named: string[]; notRecorded?: number; status: string; outside: number | null; method?: string }): BoardQuest {
  const q = copy(record(W.example))
  q.address = '0x1111111111111111111111111111111111111111'
  q.hire.distinctAgents = opts.agents
  q.hire.status = opts.status
  q.hire.marketplaces = { named: opts.named, notRecorded: opts.notRecorded ?? 0 }
  if (opts.outside === null) q.build.agents = []
  else {
    const a = q.build.agents[0]!
    a.checks['hires'] = { state: opts.outside >= 3 ? 'observed' : 'not_yet', reason: 'synthetic', independent: opts.outside, required: 3, method: opts.method ?? 'token_and_bnb_transfers_checked' }
  }
  return q
}

describe('the record quest files used as fixtures', () => {
  it('are every quest file in CLOSE_FILES', () => {
    const files = readdirSync(EVIDENCE).map((f) => `quest/${f}`).sort()
    expect(files).toEqual(CLOSE_FILES.filter((f) => f.startsWith('quest/')).slice().sort())
    expect(files).toHaveLength(Object.values(W).flat().length)
  })
  it('the example wallet is a record wallet with one side met and one side short', () => {
    expect(CLOSE_FILES as readonly string[]).toContain(`quest/${EXAMPLE_WALLET}.json`)
    const q = record(EXAMPLE_WALLET)
    expect(q.hire.status).toBe('met')
    expect(pickAgent(q, null)?.checks['hires']?.state).toBe('not_yet')
    expect(verdictFor(q, pickAgent(q, null)).kind).toBe('hiring_met')
  })
})

describe('the verdict table (UI pack 5.3)', () => {
  it('hiring met, build short: real wallets', () => {
    for (const w of [W.example, W.hiringMetNoOutside]) {
      const v = boardModel(record(w)).verdict
      expect(v).toMatchObject({ kind: 'hiring_met', lead: 'Hiring side met.', em: 'Your agent needed three outside buyers and got none.', line: 'So this wallet did not meet both sides when the window closed.' })
    }
  })
  it('both met: real wallets', () => {
    for (const w of [W.bothMet, W.severalAgents]) {
      expect(boardModel(record(w)).verdict).toMatchObject({ kind: 'both', lead: 'Both sides met.', em: 'Three hires made and three outside buyers, on the record.', line: 'BNB Chain decides who qualifies; this is what the escrow shows.' })
    }
  })
  it('several agents: the one with the most checks observed, and a switch to the others', () => {
    const q = record(W.severalAgents)
    const m = boardModel(q)
    expect(m.agents.length).toBe(q.build.agents.length)
    expect(m.agents.filter((a) => a.selected)).toHaveLength(1)
    const best = Math.max(...q.build.agents.map((a) => a.observed))
    expect(pickAgent(q, null)?.observed).toBe(best)
    // Switching to an agent with one outside buyer changes the right side and the verdict.
    const one = q.build.agents.find((a) => a.checks['hires']?.['independent'] === 1)!
    const sw = boardModel(q, NO_EXTRAS, { agent: `${one.chainId}:${one.tokenId}` })
    expect(sw.verdict).toMatchObject({ kind: 'hiring_met', em: 'Your agent needed three outside buyers and got one.' })
    expect(sw.right.count).toBe(1)
  })
  it('hiring likely, and no agent owned: real wallets', () => {
    expect(boardModel(record(W.likelyNoAgent)).verdict).toMatchObject({ kind: 'no_agent', lead: 'Hiring side likely met.', em: 'This wallet owns no agent, so the other side is empty.', line: 'Build one in Agent Forge.', forge: true })
    expect(boardModel(record(W.metNoAgent)).verdict).toMatchObject({ kind: 'no_agent', lead: 'Hiring side met.' })
    const m = boardModel(record(W.metNoAgent))
    expect(m.right.count).toBeNull()
    expect(m.foot.build).toBeNull()
  })
  it('team wallets: shown, never counted', () => {
    for (const w of W.team) {
      const m = boardModel(record(w))
      expect(m.verdict).toEqual({ kind: 'team', lead: 'A published Marque team wallet.', em: 'Its activity is shown, never counted.', line: null, forge: false })
      expect(m.left.count).toBeNull()
      expect(m.right.count).toBeNull()
      const close = m.rows[m.rows.length - 1]!
      expect(close.kind === 'close' && close.left.length + close.right.length).toBe(0)
      for (const r of m.rows) if (r.kind === 'event') expect(r.card.status.tone).toBe('plain')
    }
  })
  it('build met, hiring short (synthetic): too few agents, or one marketplace', () => {
    expect(verdictFor(synthetic({ agents: 2, named: ['marque.trade'], status: 'not_met', outside: 3 }), null).kind).toBe('no_agent')
    const fewer = synthetic({ agents: 2, named: ['marque.trade'], status: 'not_met', outside: 3 })
    expect(boardModel(fewer).verdict).toMatchObject({ kind: 'build_met', lead: 'Your agent was hired by three.', em: 'You hired 2 of 3 agents.', line: 'So this wallet did not meet both sides when the window closed.' })
    const oneMarket = synthetic({ agents: 3, named: ['marque.trade'], status: 'not_met', outside: 4 })
    expect(boardModel(oneMarket).verdict).toMatchObject({ kind: 'build_met', em: 'You hired on one marketplace; two were needed.' })
  })
  it('hiring likely with an agent, and neither side (synthetic)', () => {
    expect(boardModel(synthetic({ agents: 3, named: ['marque.trade'], notRecorded: 1, status: 'likely', outside: 1 })).verdict)
      .toMatchObject({ kind: 'likely', lead: 'Hiring side likely met.', em: "One hire's marketplace is not recorded here.", line: 'Marketplaces with their own contracts are not visible to Marque.' })
    expect(boardModel(synthetic({ agents: 1, named: ['marque.trade'], status: 'not_met', outside: 2 })).verdict)
      .toMatchObject({ kind: 'neither', lead: 'Neither side met.', em: 'You hired 1 of 3, and your agent was hired by 2 of 3.', line: 'So this wallet did not meet both sides when the window closed.' })
  })
})

describe('the spine', () => {
  const at = (d: string) => `2026-10-${d}T10:00:00.000Z`
  const q = synthetic({ agents: 13, named: ['marque.trade', 'mandatemarkets.com'], status: 'met', outside: 2 })
  const m = boardModel(q, extras([
    received({ jobId: '9001', buyer: 1, at: at('27') }),
    received({ jobId: '9002', buyer: 2, at: at('29'), status: 2, completedInWindow: false }),
    received({ jobId: '9003', buyer: 3, at: at('30') }),
    received({ jobId: '9004', buyer: 1, at: at('31') }),
  ]))
  it('is every event in date order with Close last', () => {
    const events = m.rows.filter((r) => r.kind === 'event')
    expect(events.length).toBe(q.hire.hires.length + 4)
    const times = events.map((r) => (r.kind === 'event' ? Date.parse(r.at) : 0))
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(m.rows[m.rows.length - 1]).toMatchObject({ kind: 'close', date: 'Close' })
    expect(m.rows.filter((r) => r.kind === 'close')).toHaveLength(1)
  })
  it('a not-counted hire on each side is dashed with its reason', () => {
    const left = m.rows.flatMap((r) => (r.kind === 'event' && r.card.side === 'left' ? [r.card as MadeCard] : []))
    const same = left.find((c) => c.out)!
    expect(same.status).toEqual({ word: 'Not counted', tone: 'no' })
    expect(same.line.endsWith('Same agent as an earlier hire.')).toBe(true)
    const right = m.rows.flatMap((r) => (r.kind === 'event' && r.card.side === 'right' ? [r.card as ReceivedCard] : []))
    const delivered = right.find((c) => c.key === '97:9002')!
    expect(delivered).toMatchObject({ out: true, line: DELIVERED_NOT_COMPLETED, ordinal: null, status: { word: 'Not counted', tone: 'no' } })
    expect(right.find((c) => c.key === '97:9004')).toMatchObject({ out: true, ordinal: null })
    expect(right.filter((c) => !c.out).map((c) => c.title)).toEqual(['Outside wallet 1', 'Outside wallet 2'])
  })
  it('the Close node carries the missing slots', () => {
    const close = m.rows[m.rows.length - 1]!
    expect(close.kind).toBe('close')
    if (close.kind !== 'close') return
    expect(close.node).toBe('miss')
    expect(close.left).toHaveLength(0)
    expect(close.right.map((c) => c.title)).toEqual(['No third outside wallet'])
    expect(close.right[0]!.line).toBe('None completed a hire of Spartans before 12:00 UTC on Thu 5 Nov.')
    const short = boardModel(synthetic({ agents: 1, named: ['marque.trade'], status: 'not_met', outside: 0 }))
    const c2 = short.rows[short.rows.length - 1]!
    expect(c2.kind === 'close' && c2.left.map((c) => c.title)).toEqual(['No second hire', 'No third hire'])
    expect(c2.kind === 'close' && c2.right.map((c) => c.title)).toEqual(['No first outside wallet', 'No second outside wallet', 'No third outside wallet'])
  })
  it('says when funding was not checked, and when the builder funded a buyer', () => {
    const notChecked = boardModel(synthetic({ agents: 3, named: ['marque.trade', 'pokter.xyz'], status: 'met', outside: 1, method: 'transfers_not_checked' }), extras([received({ jobId: '1', buyer: 1, at: at('20') })]))
    const card = notChecked.rows.find((r) => r.kind === 'event' && r.card.side === 'right')
    expect(card?.kind === 'event' && card.card.line).toBe('Funding was not checked just now.')
    const checked = boardModel(synthetic({ agents: 3, named: ['marque.trade', 'pokter.xyz'], status: 'met', outside: 1 }), extras([received({ jobId: '1', buyer: 1, at: at('20') })]))
    const c = checked.rows.find((r) => r.kind === 'event' && r.card.side === 'right')
    expect(c?.kind === 'event' && c.card.line).toBe('No funding from this wallet found on chain. BNB Chain checks ownership.')
    const funded = boardModel(synthetic({ agents: 3, named: ['marque.trade', 'pokter.xyz'], status: 'met', outside: 1 }), extras([received({ jobId: '1', buyer: 1, at: at('20') }), received({ jobId: '2', buyer: 2, at: at('21') })]))
    const f = funded.rows.find((r) => r.kind === 'event' && r.card.side === 'right')
    expect(f?.kind === 'event' && f.card.status.tone).toBe('plain')
    expect(f?.kind === 'event' && f.card.line).toContain('This wallet funded 1 of the 2 buyers shown')
  })
  it('the example wallet: thirteen agents on two marketplaces, met on its day, three outside wallets missing', () => {
    const e = boardModel(record(W.example))
    expect(e.left.count).toBe(3)
    expect(e.right).toMatchObject({ title: 'Spartans was hired', count: 0 })
    expect(e.foot.marketsTitle).toBe('Marketplaces: Marque and Mandate')
    expect(e.foot.marketsLine).toBe('Two where two were needed. One counted hire names no marketplace. The hiring side was met on Wed 28 Oct.')
    expect(e.foot.build?.map((r) => r.word)).toEqual(['Met', 'Met', 'Not met', 'Met', 'Not met', 'Met'])
  })
})

describe('the count note follows the code (UI pack 5.5)', () => {
  it('is the exact sentence', () => {
    expect(countNote()).toBe('A hire you made counts once it is funded in the window. A hire of your agent counts once it is completed. BNB Chain decides who qualifies. U is United Stables, a dollar stablecoin.')
  })
  it('made: a hire counts from its deposit, so a funded job that never delivered counts', () => {
    expect(COUNTING.made).toBe('funded')
    expect(FUNDED_STATUSES.has(1)).toBe(true)
    expect(CAMPAIGN_QUEST).toMatch(/const funded = FUNDED_STATUSES\.has\(status\) \|\| r\['funded_tx'\] != null/)
    expect(CAMPAIGN_QUEST).toMatch(/fundedInWindow = fundedAt !== null && Date\.parse\(fundedAt\) <= campaignEndMs/)
    // A Funded-only hire with no reason shows as counted on the board.
    const q = copy(record(W.example))
    q.hire.hires[0]!.status = 'FUNDED'
    const card = boardModel(q).rows.find((r) => r.kind === 'event' && r.card.side === 'left')
    expect(card?.kind === 'event' && card.card.status).toEqual({ word: 'Funded, not delivered', tone: 'ok' })
  })
  it('received: only a completed hire in the window counts; delivered is not enough', () => {
    expect(COUNTING.received).toBe('completed')
    expect(CAMPAIGN_QUEST).toMatch(/provider = any\(\$\{pgArray\(providers\)\}::text\[\]\) and status = 3/)
    expect(CAMPAIGN_QUEST).toMatch(/completedDuringCampaign\(\{ fundedAt: iso\(j\['funded_at'\]\), completedAt: iso\(j\['completed_at'\]\) \}\)/)
    expect(receivedReason(received({ jobId: '1', buyer: 1, at: CAMPAIGN.start, status: 2, completedInWindow: false }))).toBe(DELIVERED_NOT_COMPLETED)
    expect(receivedReason(received({ jobId: '1', buyer: 1, at: CAMPAIGN.start, status: 3, completedInWindow: false }))).toBe(DELIVERED_NOT_COMPLETED)
    expect(receivedReason(received({ jobId: '1', buyer: 1, at: CAMPAIGN.start }))).toBeNull()
  })
  it('the board window test is the code\'s completedDuringCampaign', () => {
    const cases: Array<[string | null, string | null]> = [
      ['2026-10-02T00:00:00Z', '2026-10-03T00:00:00Z'], ['2026-09-30T00:00:00Z', '2026-10-03T00:00:00Z'],
      ['2026-11-05T11:00:00Z', '2026-11-05T12:30:00Z'], ['2026-11-05T11:00:00Z', '2026-11-05T11:59:59Z'],
      ['2026-10-10T00:00:00Z', '2026-10-09T00:00:00Z'], [null, '2026-10-09T00:00:00Z'], ['2026-10-10T00:00:00Z', null],
      [CAMPAIGN.start, CAMPAIGN.end],
    ]
    for (const [fundedAt, completedAt] of cases) expect(completedInWindow(fundedAt, completedAt)).toBe(completedDuringCampaign({ fundedAt, completedAt }))
  })
  it('the not-counted rules are the ones the code applies', () => {
    const rules = notCountedRules(3)
    expect(rules.map((r) => r.title)).toEqual([
      'Paid by a Marque team or test wallet', "Paid by the agent's own owner or agent wallet", 'Paid by a wallet the builder funded', 'Never delivered', 'The same agent twice',
    ])
    expect(rules[0]!.small).toBe('3 published addresses')
    expect(CAMPAIGN_QUEST).toContain('const team = teamWallets().includes(lower)')
    expect(CAMPAIGN_QUEST).toContain("else if (provider === wallet) reason = 'This wallet hired itself.'")
    expect(CAMPAIGN_QUEST).toContain('.filter((c) => !builder.has(c))')
    expect(CAMPAIGN_QUEST).toContain('const independent = clients.filter((c) => !funded.has(c))')
    expect(CAMPAIGN_QUEST).toContain("else if (!row.reason) row.reason = 'Same agent as an earlier hire.'")
    // Dropped: the counting code has no zero-deposit, pair or rating rule. If one is added, add its rule back.
    expect(CAMPAIGN_QUEST).not.toMatch(/budget|zero deposit|funded_raw/i)
    expect(CAMPAIGN_QUEST).not.toMatch(/each other|mutual|reciprocal/i)
    expect(CAMPAIGN_QUEST).not.toMatch(/rating|feedback/i)
  })
})

describe('the record at the close', () => {
  const f = CLOSE_RECORD.figures
  const fig = (prefix: string) => f.figures.find((r) => r.what.startsWith(prefix))!
  it('every number equals CLOSE_RECORD.figures', () => {
    const c = recordCards(f)
    const mainnet = fig('Outside jobs on BSC mainnet')
    const delivered = fig('Of those 48, delivered') as unknown as { delivered: number; settled: number }
    const checks = fig('Chain checks') as unknown as { agreed: number; decided: number }
    expect(c.hiring.map((r) => r.value)).toEqual([String(mainnet.value), String(fig('Outside jobs on BSC testnet').value), '06:50:32'])
    expect(c.hiring[0]!.small).toBe(`from ${mainnet['wallets'] as number} wallets; ${fig('Of those 48, paid by').value} came from wallets that also run agents listed on Marque`)
    expect(c.hiring[2]!.small).toBe('UTC on Thu 5 Nov, five hours before the close')
    expect(String(fig('Last job created').value)).toContain(c.hiring[2]!.value)
    expect(c.checking.map((r) => r.value)).toEqual([String(delivered.delivered), `${checks.agreed} of ${checks.decided}`, String(fig('Team test jobs').value)])
    expect(c.checking[0]!.small.startsWith(`${delivered.settled} had settled`)).toBe(true)
    expect(c.intro).toBe("The list of jobs was fixed at the last block before 12:00 UTC on Thu 5 Nov and read from Marque's public APIs at 12:00:24 UTC. It cannot change. Each job's state is re-read every day, so settled can still rise.")
  })
  it('drops a row whose figure is missing instead of filling it in', () => {
    const c = recordCards({ ...f, figures: f.figures.filter((r) => !r.what.startsWith('Team test jobs')) })
    expect(c.checking.map((r) => r.label)).not.toContain('Team test jobs on BSC mainnet')
  })
})

describe('the other side, today', () => {
  const close = Date.parse(CAMPAIGN.end)
  const a = (name: string, hirers: number, listedAt: string | null, registeredAt = '2026-10-05T00:00:00Z') => ({ name, hirers, listedAt, registeredAt })
  it('splits at three other wallets, sorts by count then name, and keeps late listings apart', () => {
    const cols = otherSideColumns([a('B', 3, '2026-10-10T00:00:00Z'), a('A', 3, null), a('C', 5, '2026-10-12T00:00:00Z'), a('D', 1, '2026-10-09T00:00:00Z'), a('E', 0, '2026-12-10T00:00:00Z'), a('F', 0, null, '2026-11-20T00:00:00Z')], close, 3)
    expect(cols.requiredWord).toBe('three')
    expect(cols.reached.map((x) => x.name)).toEqual(['C', 'A', 'B'])
    expect(cols.short.map((x) => x.name)).toEqual(['D'])
    expect(cols.late.map((x) => x.name)).toEqual(['E', 'F'])
  })
})

describe('no sample figures in production code', () => {
  const dir = new URL('./', import.meta.url)
  const files = [
    ...readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('.test.ts')).map((f) => new URL(f, dir)),
    new URL('[address]/page.tsx', dir), new URL('[address]/board/route.ts', dir), new URL('../../lib/set-and-earn-shelf.ts', dir),
  ]
  it('has none of the prototype samples', () => {
    for (const file of files) {
      const src = readFileSync(file, 'utf8')
      for (const bad of ['Ledgerlight', 'Keel 0.05', '78 of 81', '06:50:32', 'Cresthold', 'Pokter and Mandate', 'Sample figures']) expect(src, `${file.pathname} has ${bad}`).not.toContain(bad)
      expect(src, `${file.pathname} types 48`).not.toMatch(/\b48\b/)
    }
  })
})

describe('one agent, one name on the board', () => {
  it('names reference agents from the reference list on both networks, never by token id', async () => {
    const { agentName } = await import('./both-sides-model')
    const { REFERENCE_AGENTS } = await import('../../lib/reference-agents')
    const ref = REFERENCE_AGENTS[0]!
    expect(agentName(56, String(ref.erc8004.tokenId), null)).toBe(ref.name)
    expect(agentName(97, String(ref.erc8004Testnet.tokenId), 'something else')).toBe(ref.name)
    expect(agentName(56, '999999999', 'Outside Agent')).toBe('Outside Agent')
    expect(agentName(56, '999999999', null)).toBe('Agent #999999999')
  })
})
