/**
 * The Positions page's sample addresses (UI pack 4.9, 20 Dec 2026). Each is a real third-party wallet, found on chain
 * on 20 Dec 2026 and read through the positions API, that showed its case that day. The pool watcher checks them once
 * a day and logs `sample-case-lost` when one stops showing its case, so a stale chip is noticed, not shipped for weeks.
 *
 * "A loan near liquidation" has no sample: no real wallet with a Venus loan under health 1.25 could be found within the
 * public RPC's log limits on 20 Dec 2026, so the chip is left out (never a manufactured position of our own; AGENTS.md
 * keeps Marque's own Venus position above health 2.5).
 */
export type SampleCase = 'loan' | 'lp' | 'idle' | 'grid'

export interface PositionSample {
  case: SampleCase
  label: string
  addr: `0x${string}`
}

export const POSITION_SAMPLES: readonly PositionSample[] = [
  { case: 'lp', label: 'A live LP position', addr: '0xceb8293d8b0e60a2300913ffd64483aedf477ea2' },
  { case: 'idle', label: 'Idle capital', addr: '0x8894E0a0c962CB723c1976a4421c95949bE2D4E3' },
  { case: 'grid', label: 'A grid candidate', addr: '0x59baaf62a9b03ee9e53d9e077bdb846b916ae7d0' },
]

/** The person's line for a Venus loan on the Positions page: under it, the loan needs them now. */
export const LOAN_LINE = 1.25
/** A balance under this many dollars is dust, never a position (D7). */
export const DUST_USD = 1
const STABLES = new Set(['USDT', 'USDC', 'FDUSD', 'U', 'DAI', 'TUSD', 'BUSD'])

export interface SampleFacts {
  healthFactor: number | null
  liveRanges: number
  idleStableUsd: number
  breakEvenUsd: number | null
  balances: ReadonlyArray<{ symbol: string; valueUsd: number | null }>
}

/** Whether a reading still shows the case its chip promises, by the same rules the page groups positions with. */
export function showsCase(c: SampleCase, f: SampleFacts): boolean {
  switch (c) {
    case 'loan': return f.healthFactor !== null && f.healthFactor < LOAN_LINE
    case 'lp': return f.liveRanges > 0
    case 'idle': return f.breakEvenUsd !== null && f.idleStableUsd > f.breakEvenUsd
    case 'grid': return f.balances.some((b) => !STABLES.has(b.symbol.toUpperCase()) && (b.valueUsd ?? 0) >= DUST_USD)
  }
}
