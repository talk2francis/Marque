import { clockLabel, dayLabel, numberWord, secondsLabel } from './both-sides-copy'

/**
 * "Both sides of the record at the close" (UI pack 5.4): every number comes from CLOSE_RECORD.figures
 * (docs/evidence/set-and-earn-close-2026-11-05/close-figures.json). Rows are found by what they say they are; a row
 * that is missing is dropped from the page, never filled in.
 */
export interface CloseFigures {
  readAt: string
  window: { start: string; end: string }
  figures: ReadonlyArray<{ what: string; value: number | string; [k: string]: unknown }>
}
export interface RecordRow { value: string; label: string; small: string }
export interface RecordCards { intro: string; hiring: RecordRow[]; checking: RecordRow[] }

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export function recordCards(f: CloseFigures): RecordCards {
  const find = (prefix: string) => f.figures.find((r) => r.what.startsWith(prefix)) ?? null
  const mainnet = find('Outside jobs on BSC mainnet')
  const alsoRun = f.figures.find((r) => r.what.includes('wallets that also run agents')) ?? null
  const delivered = f.figures.find((r) => n(r['delivered']) !== null) ?? null
  const checks = f.figures.find((r) => n(r['agreed']) !== null && n(r['decided']) !== null) ?? null
  const team = find('Team test jobs on BSC mainnet')
  const testnet = find('Outside jobs on BSC testnet')
  const last = find('Last job created inside the window')

  const hiring: RecordRow[] = []
  const mainnetN = n(mainnet?.value)
  if (mainnetN !== null) {
    const wallets = n(mainnet?.['wallets'])
    const also = n(alsoRun?.value)
    const small = [wallets !== null ? `from ${wallets} wallets` : null, also !== null ? `${also} came from wallets that also run agents listed on Marque` : null].filter(Boolean).join('; ')
    hiring.push({ value: String(mainnetN), label: 'Outside jobs on BSC mainnet in the window', small })
  }
  const testnetN = n(testnet?.value)
  if (testnetN !== null) hiring.push({ value: String(testnetN), label: 'Outside jobs on BSC testnet in the window', small: 'paid in test tokens' })
  if (typeof last?.value === 'string' && Number.isFinite(Date.parse(last.value))) {
    const hours = Math.floor((Date.parse(f.window.end) - Date.parse(last.value)) / 3_600_000)
    const before = hours >= 1 ? `, ${numberWord(hours)} hour${hours === 1 ? '' : 's'} before the close` : ', inside the last hour before the close'
    hiring.push({ value: secondsLabel(last.value), label: 'The last job created inside the window', small: `UTC on ${dayLabel(last.value)}${before}` })
  }

  const checking: RecordRow[] = []
  const deliveredN = n(delivered?.['delivered'])
  if (deliveredN !== null) {
    const settled = n(delivered?.['settled'])
    checking.push({ value: String(deliveredN), label: 'Of those, delivered', small: settled !== null ? `${settled} had settled at the close; settlements after it can raise that` : 'settlements after the close can still rise' })
  }
  const agreed = n(checks?.['agreed'])
  const decided = n(checks?.['decided'])
  if (agreed !== null && decided !== null) checking.push({ value: `${agreed} of ${decided}`, label: 'Agent answers that matched the chain', small: 'when Marque re-checked them against BNB Chain' })
  const teamN = n(team?.value)
  if (teamN !== null) checking.push({ value: String(teamN), label: 'Team test jobs on BSC mainnet', small: 'shown in the record, never counted' })

  const intro = `The list of jobs was fixed at the last block before ${clockLabel(f.window.end)} UTC on ${dayLabel(f.window.end)} and read from Marque's public APIs at ${secondsLabel(f.readAt)} UTC. It cannot change. Each job's state is re-read every day, so settled can still rise.`
  return { intro, hiring, checking }
}

export const recordHeads = {
  hiring: { title: 'Hiring', sub: 'Outside jobs made through Marque in the window' },
  checking: { title: 'Checking', sub: 'What happened to those jobs, and what was left out' },
} as const

