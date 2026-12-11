'use client'
import { useEffect, useState } from 'react'

/** The same moment in the visitor's own time zone, added after hydration so server and browser HTML agree. */
export function LocalTime({ seconds }: { seconds: number }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    try {
      const d = new Date(seconds * 1000)
      const parts = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).formatToParts(d)
      const zone = parts.find((p) => p.type === 'timeZoneName')?.value
      if (zone === 'UTC' || zone === 'GMT') return
      setText(`${parts.filter((p) => p.type !== 'timeZoneName').map((p) => p.value).join('').trim()} ${zone ?? ''} your time`.trim())
    } catch { /* no local time: the UTC stamp stays */ }
  }, [seconds])
  return text ? <span> ({text})</span> : null
}
