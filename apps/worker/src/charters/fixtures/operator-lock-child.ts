// Child process for operator-lock.integration.test.ts: takes the operator lock in its own process, optionally claims
// the Range grant row (as a pass does just before its relay call), reports on stdout, then waits to be killed.
import { acquireOperatorLock, stopOnSignals } from '../operator-lock.js'
import { claimV2Grant } from '../v2/keys.js'

const mode = process.argv[2] ?? 'lock'
const lock = await acquireOperatorLock('test')
if (!lock) { console.log('busy'); process.exit(4) }
if (mode === 'claim') {
  const ok = await claimV2Grant({ chainId: 97, charter: process.argv[3]!, wallet: `0x${'b'.repeat(40)}`, expiresAt: new Date('2027-01-09T00:00:00Z'), kindCode: 4, agent: 'bound', reconciled: [] })
  console.log(ok !== null ? 'claimed' : 'claim-lost')
} else if (mode === 'steps') {
  // A procedure of five steps, each checked against the lock; SIGTERM lets the current step finish, then stops.
  stopOnSignals(lock)
  console.log('locked')
  let done = 0
  for (let i = 1; i <= 5; i++) {
    if (lock.stopping()) break
    await lock.assertHeld(`step ${i}`)
    await new Promise((r) => setTimeout(r, 400))
    done = i
    console.log(`step ${i} done`)
  }
  console.log(`stopped after ${done} of 5`)
  await lock.release()
  process.exit(0)
} else console.log('locked')
// The relay call "in flight": never returns. The parent kills this process.
setInterval(() => undefined, 60_000)
