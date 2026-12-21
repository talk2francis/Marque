// Seconds until the hard stop (21 Dec 2026): the traffic deadline or the next maintenance window start, whichever is
// first, capped at the given number of seconds. The workflow runs each traffic step under `timeout -s KILL` for this
// many seconds, a watchdog outside Node that holds even if a navigation, a page read or k6 stalls. Prints 0 and exits 1
// when no time is left (or not_before is not a time), so the step does not start.
import { hardStopAt } from './capacity-guards.mjs'

const cap = Number(process.argv[2])
let left = 0
try {
  const now = Date.now()
  left = Math.floor((Math.min(hardStopAt(process.env.NOT_BEFORE, now), now + (Number.isFinite(cap) && cap > 0 ? cap * 1000 : Infinity)) - now) / 1000)
} catch { left = 0 }
console.log(String(Math.max(0, left)))
if (!(left >= 1)) process.exitCode = 1
