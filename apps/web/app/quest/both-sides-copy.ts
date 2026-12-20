import { CAMPAIGN } from '@marque/commerce/rules'

/**
 * Words and fixed facts for Set and Earn "Both sides" (UI pack, 20 Dec 2026). Pure: the server page, the browser board
 * and the tests read the same strings. No figure lives here; every number on the page is read from chain or from the
 * preserved record at the close.
 */

/**
 * The example wallet the hero links to: a real campaign wallet from the record's quest files (CLOSE_FILES), with the
 * hiring side met (13 different agents on two named marketplaces) and the build side short (its agent, Spartans on BSC
 * testnet, had no completed hire from an outside wallet in the window). Checked against its record file in the tests.
 */
export const EXAMPLE_WALLET = '0xb833c2ee1d6cee3933a8ab525cc4a1c8f812a6e2'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const pad = (n: number) => String(n).padStart(2, '0')

/** "Wed 14 Oct", in UTC. Formatted by hand so the server and the browser always agree. */
export function dayLabel(iso: string): string {
  const d = new Date(iso)
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}
/** "14 Oct", in UTC. */
export function shortDay(iso: string): string {
  const d = new Date(iso)
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}
/** "12:00", in UTC. */
export function clockLabel(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}
/** "12:00:24", in UTC. */
export function secondsLabel(iso: string): string {
  const d = new Date(iso)
  return `${clockLabel(iso)}:${pad(d.getUTCSeconds())}`
}

/** "Thu 5 Nov, 12:00 UTC": the close, from CAMPAIGN.end. */
export const closeLabel = (): string => `${dayLabel(CAMPAIGN.end)}, ${clockLabel(CAMPAIGN.end)} UTC`
/** "12:00 UTC on Thu 5 Nov". */
export const closeAt = (): string => `${clockLabel(CAMPAIGN.end)} UTC on ${dayLabel(CAMPAIGN.end)}`
/** "1 Oct to 5 Nov". */
export const windowLabel = (): string => `${shortDay(CAMPAIGN.start)} to ${shortDay(CAMPAIGN.end)}`

const WORDS = ['none', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'] as const
/** "two"; numbers past twelve stay digits. */
export function numberWord(n: number): string {
  return WORDS[n] ?? String(n)
}
export const capital = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s)
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'] as const
export const ordinal = (n: number): string => ORDINALS[n - 1] ?? `number ${n}`

/** "A, B and C". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

export const CATEGORY_WORD: Record<string, string> = {
  yield: 'Yield', grid: 'Grid trading', rebalancing: 'Rebalancing', health_factor: 'Health factor', security: 'Security',
}
export const categoryWord = (c: string | null | undefined): string | null => (c && c !== 'unclassified' ? CATEGORY_WORD[c] ?? null : null)
export const networkWord = (chainId: number): string => (chainId === 97 ? 'BSC testnet' : 'BSC mainnet')

/**
 * What counts, on each side, as `packages/commerce/src/campaign-quest.ts` applies it:
 *   made      hireTrack: a hire counts once the chain recorded its deposit (JobFunded, FUNDED_STATUSES) in the window;
 *   received  buildChecks: a hire of the agent counts once it is completed (status 3) in the window
 *             (completedDuringCampaign) by a wallet that is neither the owner, the agent wallet, nor funded by them.
 * The count note is written from this object, and a test checks the object against the code.
 */
export const COUNTING = { made: 'funded', received: 'completed' } as const

export function countNote(c: typeof COUNTING = COUNTING): string {
  return `A hire you made counts once it is ${c.made} in the window. A hire of your agent counts once it is ${c.received}. BNB Chain decides who qualifies. U is United Stables, a dollar stablecoin.`
}

/** The right side's reason for a delivered job that was not completed before the close. */
export const DELIVERED_NOT_COMPLETED = 'Delivered, not completed before the close.'

/**
 * "When a hire is not counted": only the rules Set and Earn's counting code applies (campaign-quest.ts and
 * campaign-window.ts). The brief's eight were checked one by one; the three the code does not apply are dropped
 * (a zero deposit, builders who only hire each other, a rating not tied to its job). `code` names where each kept
 * rule is applied, and the tests read those places.
 */
export interface NotCountedRule { title: string; small: string; code: string }
export function notCountedRules(teamWalletCount: number | null): NotCountedRule[] {
  return [
    {
      title: 'Paid by a Marque team or test wallet',
      small: teamWalletCount ? `${teamWalletCount} published ${teamWalletCount === 1 ? 'address' : 'addresses'}` : 'the published team list',
      code: 'questFor: excluded.team from teamWallets()',
    },
    { title: "Paid by the agent's own owner or agent wallet", small: 'a self hire', code: 'hireTrack: provider === wallet; buildChecks: clients not in builder' },
    { title: 'Paid by a wallet the builder funded', small: 'where that funding is visible on chain', code: 'buildChecks: funded.has(client)' },
    { title: 'Never delivered', small: "no answer was submitted, so the agent's side does not count it", code: 'buildChecks: status = 3, completedDuringCampaign' },
    { title: 'The same agent twice', small: 'three hires means three different agents', code: 'hireTrack: Same agent as an earlier hire' },
  ]
}

export const SEE = {
  can: "Jobs in BNB Chain's ERC-8183 escrow on BSC mainnet and testnet, ERC-8004 registrations, agent cards, and transfers between wallets on chain.",
  cannot: "BNB Chain's sign-up list, who owns a wallet, funding routed through exchanges or bridges, and hires on marketplaces that run their own contracts. A hire there can show as missing here when it was not.",
} as const
