/** Number words for the Positions page. Pure, shared by the page and its tests. */

const grouped = (v: number, dp: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })

/** Dollars: whole dollars from $100, cents below. A negative reads "-$12". */
export function usd(v: number): string {
  const a = Math.abs(v)
  const body = a >= 100 ? grouped(Math.round(a), 0) : grouped(a, 2)
  return `${v < 0 && Number(body.replace(/,/g, '')) !== 0 ? '-' : ''}$${body}`
}

/** A rough yearly figure ("about $63 a year"): whole dollars from $10. */
export function usdAbout(v: number): string {
  const a = Math.abs(v)
  return `$${a >= 10 ? grouped(Math.round(a), 0) : grouped(a, 2)}`
}

/** A signed change: "+$120", "-$48", "$0". */
export function usdChange(v: number): string {
  const body = usd(Math.abs(v))
  if (body === '$0.00' || body === '$0') return '$0'
  return `${v > 0 ? '+' : '-'}${body}`
}

/** A token price: cents, or four significant figures under one cent. */
export function price(v: number): string {
  const a = Math.abs(v)
  if (a > 0 && a < 0.01) return `$${a.toPrecision(4)}`
  return `$${grouped(a, 2)}`
}

/** A bound on a chart axis or a range: whole dollars from $100, cents below. */
export function priceShort(v: number): string {
  const a = Math.abs(v)
  if (a >= 100) return `$${grouped(Math.round(a), 0)}`
  return price(a)
}

/** A token amount: whole units from 100, two decimals from 1, four significant figures below. */
export function amount(v: number): string {
  const a = Math.abs(v)
  if (a === 0) return '0'
  if (a >= 100) return grouped(Math.round(a), 0)
  if (a >= 1) return grouped(a, 2)
  // Never scientific notation (live 20 Dec 2026: "7.2e-17 BNB"); a trace reads as under a millionth.
  if (a < 1e-6) return 'under 0.000001'
  return String(Number(a.toPrecision(4)))
}

/** A plain ratio in the pool's own unit, for pairs with no dollar side. */
export function ratio(v: number): string {
  const a = Math.abs(v)
  if (a >= 100) return grouped(Math.round(a), 0)
  if (a >= 1) return grouped(a, 4)
  return String(Number(a.toPrecision(4)))
}

export function pct(v: number, dp = 1): string {
  return `${Math.abs(v).toFixed(dp)}%`
}

export const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'] as const
export function countWord(n: number): string {
  return COUNT_WORDS[n] ?? String(n)
}

export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
}

export function shortAddress(a: string): string {
  return `${a.slice(0, 6)}...${a.slice(-4)}`
}
