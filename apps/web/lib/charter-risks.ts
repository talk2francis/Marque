import type { CharterKind } from '@marque/charters/client'

/**
 * What can go wrong, per Charter kind (02.1): the loss scenarios, the execution limits, and the conditions under which a
 * protective action can fail. Shown in the Seal before the wallet opens, with a checkbox the owner must tick.
 */
export const COMMON_RISKS: readonly string[] = [
  'Actions are sent by Marque’s agents and a backup watcher at intervals, not instantly. If both are offline, nothing acts until you, or anyone, presses Run now.',
  'A network outage, a congested block or a gas spike can delay an action past the moment it was needed.',
  'Marque has reviewed the contracts internally and found issues, some still present in the deployed contracts. There has been no independent audit. A defect could cost you the amounts you allow below.',
  'You can end the Charter at any time from your wallet, with or without Marque (end() on its address).',
]

export const KIND_RISKS: Readonly<Record<CharterKind, readonly string[]>> = {
  loan: [
    'A fast price drop can take your Venus position from safe to liquidatable between two checks. The guard can then be too late, and Venus liquidates part of your collateral with a penalty.',
    'It repays only from the stablecoin in your wallet. If the wallet holds less than a repayment, or the budget is used up, it cannot act.',
    'If Venus pauses repayments, or its price oracle is stale or wrong, repayment fails or comes too late.',
    'Each repayment moves money from your wallet into your Venus debt. That is the purpose, but that money is no longer free in your wallet.',
  ],
  yield: [
    'Money supplied to Venus carries Venus’s protocol risk. If Venus is exploited or insolvent, the supplied amount can be lost.',
    'When borrowing demand is high, Venus may have no free cash. A withdrawal back to your wallet then fails until cash returns, so you may not have the money when you need it.',
    'The interest rate changes all the time and can be close to zero. Tips paid per action can cost more than the interest earned on small amounts.',
    'Once the lifetime supply cap is used up, it stops supplying.',
  ],
  grid: [
    'It buys as the price falls. If the price keeps falling through the band and stays below it, you hold the bought tokens at a loss and the grid stops trading.',
    'If the price rises above the band, it has sold and stops; you miss any further rise.',
    'Orders are skipped when the pool is thin, when the price moves too far from its recent average, or when slippage would exceed the limit. A skipped order is safe but is not a trade.',
    'Once the buy cap is used up, it stops buying. A trading pause on the pool stops it too.',
  ],
  range: [
    'If the price leaves your range and does not come back, each re-centre sells part of one token for the other, and the position can be worth less than holding both tokens (impermanent loss).',
    'Re-centring pays swap fees and slippage, and stops once its move limit or loss limit is reached.',
    'While it holds your position NFT, you cannot use that position elsewhere until you end it.',
  ],
}

export const risksFor = (kind: CharterKind): readonly string[] => [...KIND_RISKS[kind], ...COMMON_RISKS]
