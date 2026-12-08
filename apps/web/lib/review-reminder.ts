/** DD 03.2: a calendar reminder before a delivered job's review window closes (RFC 5545). */

/** RFC 5545: fold lines longer than 75 octets. */
const fold = (line: string) => { const out: string[] = []; let rest = line; while (Buffer.byteLength(rest) > 75) { out.push(rest.slice(0, 74)); rest = ` ${rest.slice(74)}` } out.push(rest); return out.join('\r\n') }
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

/**
 * One event at the moment the review window closes, with alarms 24 hours and 1 hour before it (only those still ahead
 * of `nowSeconds`, plus one at the close itself). Returns null when the window has already closed.
 */
export function reviewReminderIcs(o: { chainId: number; jobId: string; reviewEndsAt: number; nowSeconds: number; base?: string }): string | null {
  const { chainId, jobId, reviewEndsAt, nowSeconds } = o
  if (!Number.isSafeInteger(reviewEndsAt) || reviewEndsAt <= nowSeconds) return null
  const url = `${o.base ?? 'https://marque.trade'}/jobs/${chainId}/${jobId}`
  const net = chainId === 56 ? 'BSC mainnet' : 'BSC testnet'
  const at = reviewEndsAt * 1000
  const alarms = [24 * 3600, 3600].filter((s) => reviewEndsAt - s > nowSeconds).map((s) => [
    'BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:-PT${s / 3600}H`,
    `DESCRIPTION:The review window for job #${jobId} closes in ${s / 3600 === 1 ? '1 hour' : `${s / 3600} hours`}`, 'END:VALARM',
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
