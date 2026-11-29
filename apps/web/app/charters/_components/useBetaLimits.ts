'use client'
import { useEffect, useState } from 'react'
import type { Address } from 'viem'
import type { CharterChainId, CharterKind } from '@marque/charters/client'
import { BETA_NOTE, betaRefusal } from '../../../lib/charter-limits'

/**
 * The beta limits for a new grant (E1 to E5), from what the owner's armed Charters can already spend on this network
 * (`/api/v1/charters/limits`). Interface only. While the armed set is unread or unreadable, the grant is refused rather
 * than let past the per-wallet limit.
 */
export function useBetaLimits(kind: CharterKind, chainId: CharterChainId, owner: Address | null, amount: number) {
  const [armed, setArmed] = useState<number | null | 'error'>(null)
  useEffect(() => {
    if (!owner || kind === 'range') { setArmed(null); return }
    let live = true
    setArmed(null)
    fetch(`/api/v1/charters/limits?chain=${chainId}&owner=${owner}`, { cache: 'no-store' })
      .then((r) => r.json()).then((j: { armed: number | null }) => { if (live) setArmed(typeof j.armed === 'number' ? j.armed : 'error') })
      .catch(() => { if (live) setArmed('error') })
    return () => { live = false }
  }, [kind, chainId, owner])
  const refusal = kind === 'range' ? betaRefusal('range', 0, 0)
    : !owner ? null
      : armed === null ? 'Checking the beta limits for this wallet.'
        : armed === 'error' ? 'Your armed Charters could not be read just now, so the per-wallet limit cannot be checked. Try again in a minute.'
          : betaRefusal(kind, amount, armed)
  return { refusal, note: BETA_NOTE }
}
