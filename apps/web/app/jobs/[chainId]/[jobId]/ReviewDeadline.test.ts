import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReviewDeadline, reminderSentence } from './ReviewDeadline'

beforeEach(() => vi.stubGlobal('React', React))
afterEach(() => vi.unstubAllGlobals())
const NOW = 1_797_000_000

describe('review deadline tile (Sitting B, job 97/1965)', () => {
  it('names the alarms the calendar file will carry, for short and long windows', () => {
    expect(reminderSentence(NOW + 15 * 60, NOW)).toBe('The reminder alerts 10 minutes before, and when it closes.')
    expect(reminderSentence(NOW + 7 * 86400, NOW)).toBe('The reminder alerts 24 hours, 1 hour and 10 minutes before, and when it closes.')
    expect(reminderSentence(NOW + 5 * 60, NOW)).toBe('The reminder alerts when it closes.')
  })
  it('shows the UTC deadline, a calendar tile and a real Add to calendar button on the existing review.ics', () => {
    const html = renderToStaticMarkup(React.createElement(ReviewDeadline, { chainId: 97, jobId: '1965', reviewEndsAt: 1_796_999_783 + 900, nowSeconds: 1_796_999_783 }))
    expect(html).toContain('Review window closes')
    expect(html).toContain('11 Dec 14:51 UTC')
    expect(html).toContain('dateTime="2026-12-11T14:51:23.000Z"')
    expect(html).toMatch(/<a [^>]*href="\/jobs\/97\/1965\/review\.ics"[^>]*download/)
    expect(html).toContain('Add to calendar')
    expect(html).toContain('>Dec<')
    expect(html).toContain('>11<')
    expect(html).not.toMatch(/[–—]/)
  })
})
