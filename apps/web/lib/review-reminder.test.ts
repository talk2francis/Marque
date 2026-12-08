import { describe, expect, it } from 'vitest'
import { reviewReminderIcs } from './review-reminder'

const NOW = 1_765_000_000
describe('review window reminder', () => {
  it('has the close time, both early alarms and folded lines', () => {
    const ics = reviewReminderIcs({ chainId: 56, jobId: '57300', reviewEndsAt: NOW + 3 * 86400, nowSeconds: NOW })!
    expect(ics).toContain('DTSTART:20251209T054640Z')
    expect(ics).toContain('TRIGGER:-PT24H')
    expect(ics).toContain('TRIGGER:-PT1H')
    expect(ics).toContain('TRIGGER:PT0M')
    expect(ics).toContain('UID:review-56-57300@marque.trade')
    expect(ics.endsWith('\r\n')).toBe(true)
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75)
  })
  it('drops alarms that are already in the past', () => {
    const ics = reviewReminderIcs({ chainId: 97, jobId: '9', reviewEndsAt: NOW + 2 * 3600, nowSeconds: NOW })!
    expect(ics).not.toContain('TRIGGER:-PT24H')
    expect(ics).toContain('TRIGGER:-PT1H')
    expect(ics).toContain('BSC testnet')
  })
  it('returns nothing once the window has closed', () => {
    expect(reviewReminderIcs({ chainId: 56, jobId: '1', reviewEndsAt: NOW, nowSeconds: NOW })).toBeNull()
    expect(reviewReminderIcs({ chainId: 56, jobId: '1', reviewEndsAt: Number.NaN, nowSeconds: NOW })).toBeNull()
  })
})
