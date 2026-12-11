/** DD 03.2: a calendar reminder before a delivered job's review window closes (RFC 5545). */

/** RFC 5545: fold lines longer than 75 octets. */
const fold = (line: string) => { const out: string[] = []; let rest = line; while (Buffer.byteLength(rest) > 75) { out.push(rest.slice(0, 74)); rest = ` ${rest.slice(74)}` } out.push(rest); return out.join('\r\n') }
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

/** Early alarms, in seconds before the close. */
const EARLY_ALARMS = [24 * 3600, 3600, 10 * 60] as const

/** The early alarms a reminder made now would carry: only those still ahead of `nowSeconds`. */
export function reviewReminderAlarms(reviewEndsAt: number, nowSeconds: number): number[] {
  return EARLY_ALARMS.filter((s) => reviewEndsAt - s > nowSeconds)
}

/** "24 hours", "1 hour", "10 minutes". */
export function alarmWords(s: number): string {
  if (s % 3600 === 0) return s === 3600 ? '1 hour' : `${s / 3600} hours`
  return `${s / 60} minutes`
}

/**
 * One event at the moment the review window closes, with alarms 24 hours, 1 hour and 10 minutes before it (only those
 * still ahead of `nowSeconds`, plus one at the close itself). The 10-minute alarm keeps a short testnet window (15
 * minutes) from reminding only when it is already too late to dispute. Returns null when the window has already closed.
 */
export function reviewReminderIcs(o: { chainId: number; jobId: string; reviewEndsAt: number; nowSeconds: number; base?: string }): string | null {
  const { chainId, jobId, reviewEndsAt, nowSeconds } = o
  if (!Number.isSafeInteger(reviewEndsAt) || reviewEndsAt <= nowSeconds) return null
  const url = `${o.base ?? 'https://marque.trade'}/jobs/${chainId}/${jobId}`
  const net = chainId === 56 ? 'BSC mainnet' : 'BSC testnet'
  const at = reviewEndsAt * 1000
  const alarms = reviewReminderAlarms(reviewEndsAt, nowSeconds).map((s) => [
    'BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:-PT${s % 3600 === 0 ? `${s / 3600}H` : `${s / 60}M`}`,
    `DESCRIPTION:The review window for job #${jobId} closes in ${alarmWords(s)}`, 'END:VALARM',
  ]).flat()
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Marque//Review window reminder//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:review-${chainId}-${jobId}@marque.trade`, `DTSTAMP:${stamp(nowSeconds * 1000)}`, `DTSTART:${stamp(at)}`, `DTEND:${stamp(at + 30 * 60_000)}`,
    `SUMMARY:Review window closes for job #${jobId} on ${net}`,
    `DESCRIPTION:The agent delivered. Check the result before this time. To dispute, use the wallet that paid, in the Job Room or directly on chain. After this time the payment can be released to the agent: ${url}`,
    `URL:${url}`, ...alarms,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0M', `DESCRIPTION:The review window for job #${jobId} has closed`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}
