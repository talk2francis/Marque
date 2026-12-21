import { describe, expect, it, vi } from 'vitest'
import type { PublicClient } from 'viem'

/** Act on the answer never plans a liquidation-health repay on the borrow limit (21 Dec 2026, MCS-HF-2). */
const reader = vi.hoisted(() => ({ agrees: true }))
vi.mock('@marque/positions', async (orig) => {
  const real = await orig<typeof import('@marque/positions')>()
  return {
    ...real,
    venusReader: async () => ({
      ok: true, blockNumber: 10n, readAt: '2026-12-21T00:00:00Z',
      data: {
        address: '0x0000000000000000000000000000000000000002', hasPosition: true, unreadMarkets: 0, vaiDebtUsd: 0, borrowCapacity: null,
        weightedCollateralUsd: { value: 1600 }, totalBorrowedUsd: { value: 900 }, healthFactor: { value: 1600 / 900 },
        markets: [{ vToken: '0x0000000000000000000000000000000000000009', symbol: 'vUSDT', underlyingSymbol: 'USDT', borrowedUsd: 900, suppliedUsd: 0 }],
        liquidation: { weightedUsd: 1700, debtUsd: 900, health: 1700 / 900, chainExcessUsd: 800, agrees: reader.agrees },
      },
    }),
  }
})
const { plan } = await import('./act.js')
const client = { getBlockNumber: async () => 10n, readContract: async () => { throw new Error('not in this test') } } as unknown as PublicClient
const user = '0x0000000000000000000000000000000000000002'
const repay = (agentBasis: 'liquidation' | 'unstated') => ({ action: 'repay' as const, targetHf: 2.5, market: 'USDT', agentHf: 1.889, agentRepayUsd: 220, account: user, atBlock: null, agentBasis })

describe('plan basis', () => {
  it('refuses a liquidation-health repay when the liquidation line is not confirmed, instead of using the borrow limit', async () => {
    reader.agrees = false
    const p = await plan({ client, user, intent: repay('liquidation') })
    expect(p).toMatchObject({ ok: false, code: 'basis_unconfirmed' })
  })
  it('does not refuse on basis when the line is confirmed, or when the answer did not name a basis', async () => {
    reader.agrees = true
    expect(await plan({ client, user, intent: repay('liquidation') })).not.toMatchObject({ code: 'basis_unconfirmed' })
    reader.agrees = false
    expect(await plan({ client, user, intent: repay('unstated') })).not.toMatchObject({ code: 'basis_unconfirmed' })
  })
})
