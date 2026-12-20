import { numberWord } from './both-sides-copy'

/** Rows shown per column before "Show all". */
export const FIRST_ROWS = 8

export interface OtherSideAgent { name: string; hirers: number; registeredAt: string; listedAt: string | null }

/**
 * "The other side, today" columns: agents listed by the close split by whether they reached the required number of
 * other wallets, each sorted by that count then name; agents listed after the close in their own list. An agent with
 * no listing date is placed by its registration date.
 */
export function otherSideColumns<T extends OtherSideAgent>(agents: readonly T[], closeMs: number, required: number) {
  const order = (a: T, b: T) => b.hirers - a.hirers || a.name.localeCompare(b.name)
  const placed = (a: T) => Date.parse(a.listedAt ?? a.registeredAt)
  const during = agents.filter((a) => placed(a) <= closeMs)
  return {
    requiredWord: numberWord(required),
    reached: during.filter((a) => a.hirers >= required).sort(order),
    short: during.filter((a) => a.hirers < required).sort(order),
    late: agents.filter((a) => placed(a) > closeMs).sort(order),
  }
}
