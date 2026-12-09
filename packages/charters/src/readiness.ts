import { erc20Abi, parseAbi, type Address, type PublicClient } from 'viem'
import { CHARTER_CHAINS, type CharterChainId } from './addresses.js'
import { V2, type CharterKind } from './v2.js'

/**
 * "Can it act right now?" (DD 02.2): read-only checks of what would stop a Charter from executing when its rule
 * next fires, for the owner. Funding, allowance, price data, market pause and liquidity, per kind, each read live
 * from BNB Chain at one block. This never decides an action (the contract does) and never sends anything. A check
 * that could not be read says `unknown`, never `ok`.
 */
export type CheckId = 'term' | 'funding' | 'allowance' | 'price' | 'market' | 'liquidity' | 'position'
export type CheckStatus = 'ok' | 'blocked' | 'unknown' | 'not_applicable'
export interface ReadinessCheck { id: CheckId; status: CheckStatus; detail: string }
export interface Readiness {
  /** `blocked` when any check is blocked, `unknown` when none is blocked but one could not be read. */
  canAct: 'yes' | 'blocked' | 'unknown'
  checks: ReadinessCheck[]
  blockNumber: string | null
  readAt: string
}

/** What the checks need to know about one Charter, from the index or from chain. */
export interface ReadinessInput {
  chainId: CharterChainId
  kind: CharterKind
  address: Address
  owner: Address
  status: 'armed' | 'ended' | 'expired'
  /** The kind's immutable settings as decimal strings (the index's params.p). */
  p: Record<string, unknown>
  /** Range Keeper only: the position NFT id. */
  positionId?: string | null
  /** Grid Band only: the pool's quote token (the reviewed pool list). */
  quote?: Address | null
  /** Loan Guard budget already spent (decimal string). */
  spent?: string | null
}

const REPAY = 3
const MINT = 0
const REDEEM = 1

const comptrollerAbi = parseAbi([
  'function oracle() view returns (address)',
  'function actionPaused(address market, uint8 action) view returns (bool)',
  'function supplyCaps(address market) view returns (uint256)',
])
const oracleAbi = parseAbi(['function getUnderlyingPrice(address vToken) view returns (uint256)'])
const vTokenAbi = parseAbi([
  'function getCash() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function exchangeRateStored() view returns (uint256)',
])
const poolAbi = parseAbi([
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint32, bool)',
  'function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)',
  'function liquidity() view returns (uint128)',
])
const npmAbi = parseAbi(['function ownerOf(uint256 tokenId) view returns (address)'])

const big = (v: unknown): bigint => { try { return BigInt(String(v ?? '0')) } catch { return 0n } }
const num = (v: unknown): number => Number(String(v ?? '0'))

/** The pool's arithmetic-mean tick over `window` seconds, rounded toward negative infinity (PoolOracle.twapTick). */
export function twapTickOf(cumAgo: bigint, cumNow: bigint, window: number): number {
  const delta = cumNow - cumAgo
  const w = BigInt(window)
  let tick = delta / w
  if (delta < 0n && delta % w !== 0n) tick -= 1n
  return Number(tick)
}

/** Combines the checks: any blocked is blocked; otherwise any unknown is unknown. */
export function summarizeChecks(checks: ReadinessCheck[]): Readiness['canAct'] {
  if (checks.some((c) => c.status === 'blocked')) return 'blocked'
  if (checks.some((c) => c.status === 'unknown')) return 'unknown'
  return 'yes'
}

type Read = <T>(f: () => Promise<T>) => Promise<T | null>

export async function readiness(client: PublicClient, x: ReadinessInput, now = new Date()): Promise<Readiness> {
  const readAt = now.toISOString()
  const checks: ReadinessCheck[] = []
  if (x.status !== 'armed') {
    checks.push({ id: 'term', status: 'blocked', detail: x.status === 'ended' ? 'Ended by its owner. It can no longer act.' : 'Past its end date. It can no longer act.' })
    return { canAct: 'blocked', checks, blockNumber: null, readAt }
  }
  let blockNumber: bigint
  try { blockNumber = await client.getBlockNumber({ cacheTime: 0 }) } catch {
    return { canAct: 'unknown', checks: [{ id: 'term', status: 'unknown', detail: 'BNB Chain could not be read just now.' }], blockNumber: null, readAt }
  }
  checks.push({ id: 'term', status: 'ok', detail: 'Live and within its end date.' })
  const read: Read = async (f) => { try { return await f() } catch { return null } }
  const rc = <T>(address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) =>
    read(() => client.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, blockNumber }) as Promise<T>)
  const erc20 = (token: Address, fn: 'balanceOf' | 'allowance', args: readonly Address[]) => rc<bigint>(token, erc20Abi, fn, args)

  if (x.kind === 'loan' || x.kind === 'yield') {
    const vToken = String(x.kind === 'loan' ? x.p['vDebt'] : x.p['vToken']) as Address
    const market = CHARTER_CHAINS[x.chainId].markets.find((m) => m.vToken.toLowerCase() === vToken.toLowerCase())
    const comptroller = CHARTER_CHAINS[x.chainId].comptroller
    if (!market) {
      checks.push({ id: 'market', status: 'unknown', detail: 'The Venus market is not on the reviewed list.' })
      return { canAct: summarizeChecks(checks), checks, blockNumber: blockNumber.toString(), readAt }
    }
    const oracle = await rc<Address>(comptroller, comptrollerAbi, 'oracle')
    const price = oracle ? await rc<bigint>(oracle, oracleAbi, 'getUnderlyingPrice', [vToken]) : null
    // A repayment reads health, so it needs every price; a Yield Sweep reads health only in collateral mode.
    const needsPrice = x.kind === 'loan' || big(x.p['minHealthAfter']) > 0n
    checks.push(!needsPrice ? { id: 'price', status: 'not_applicable', detail: 'Supplying and withdrawing use no price unless this market is your collateral.' }
      : price === null ? { id: 'price', status: 'unknown', detail: 'Venus price could not be read.' }
      : price === 0n ? { id: 'price', status: 'blocked', detail: `Venus has no price for ${market.symbol}. Venus refuses the action until it does.` }
      : { id: 'price', status: 'ok', detail: `Venus prices ${market.symbol}.` })

    if (x.kind === 'loan') {
      const minRepay = big(x.p['minRepay'])
      const left = big(x.p['budget']) - big(x.spent)
      const need = minRepay > 0n ? minRepay : 1n
      const [bal, allow, paused] = await Promise.all([
        erc20(market.token, 'balanceOf', [x.owner]), erc20(market.token, 'allowance', [x.owner, x.address]),
        rc<boolean>(comptroller, comptrollerAbi, 'actionPaused', [vToken, REPAY]),
      ])
      checks.push(left < need ? { id: 'funding', status: 'blocked', detail: `Its budget is used up (${left} left, smallest repayment ${need}).` }
        : bal === null ? { id: 'funding', status: 'unknown', detail: 'Wallet balance could not be read.' }
        : bal < need ? { id: 'funding', status: 'blocked', detail: `Your wallet holds less ${market.symbol} than its smallest repayment.` }
        : { id: 'funding', status: 'ok', detail: `Your wallet holds ${market.symbol} for a repayment.` })
      checks.push(allow === null ? { id: 'allowance', status: 'unknown', detail: 'Allowance could not be read.' }
        : allow < need ? { id: 'allowance', status: 'blocked', detail: `The ${market.symbol} allowance you gave it is below its smallest repayment.` }
        : { id: 'allowance', status: 'ok', detail: `It may draw ${market.symbol} from your wallet.` })
      checks.push(paused === null ? { id: 'market', status: 'unknown', detail: 'Venus pause state could not be read.' }
        : paused ? { id: 'market', status: 'blocked', detail: `Venus has paused repayments in ${market.symbol}.` }
        : { id: 'market', status: 'ok', detail: `Venus accepts repayments in ${market.symbol}.` })
      checks.push({ id: 'liquidity', status: 'not_applicable', detail: 'A repayment needs no market liquidity.' })
    } else {
      const minAction = big(x.p['minAction'])
      const [allowU, allowV, mintPaused, redeemPaused, cash, cap, supply, rate] = await Promise.all([
        erc20(market.token, 'allowance', [x.owner, x.address]), erc20(vToken, 'allowance', [x.owner, x.address]),
        rc<boolean>(comptroller, comptrollerAbi, 'actionPaused', [vToken, MINT]), rc<boolean>(comptroller, comptrollerAbi, 'actionPaused', [vToken, REDEEM]),
        rc<bigint>(vToken, vTokenAbi, 'getCash'), rc<bigint>(comptroller, comptrollerAbi, 'supplyCaps', [vToken]),
        rc<bigint>(vToken, vTokenAbi, 'totalSupply'), rc<bigint>(vToken, vTokenAbi, 'exchangeRateStored'),
      ])
      checks.push({ id: 'funding', status: 'not_applicable', detail: 'It moves only what is above or below your band.' })
      const allowDetail: string[] = []
      if (allowU === 0n) allowDetail.push(`no ${market.symbol} allowance, so it cannot supply`)
      if (allowV === 0n) allowDetail.push(`no v${market.symbol} allowance, so it cannot withdraw`)
      checks.push(allowU === null || allowV === null ? { id: 'allowance', status: 'unknown', detail: 'Allowances could not be read.' }
        : allowDetail.length ? { id: 'allowance', status: 'blocked', detail: `It has ${allowDetail.join(' and ')}.` }
        : { id: 'allowance', status: 'ok', detail: `It may supply ${market.symbol} and withdraw v${market.symbol}.` })
      const pausedWhat = [mintPaused ? 'supply' : null, redeemPaused ? 'withdrawals' : null].filter(Boolean)
      const capFull = cap !== null && supply !== null && rate !== null && (cap === 0n || supply * rate / 10n ** 18n >= cap)
      checks.push(mintPaused === null || redeemPaused === null ? { id: 'market', status: 'unknown', detail: 'Venus pause state could not be read.' }
        : pausedWhat.length ? { id: 'market', status: 'blocked', detail: `Venus has paused ${pausedWhat.join(' and ')} in ${market.symbol}.` }
        : capFull ? { id: 'market', status: 'blocked', detail: `The Venus ${market.symbol} market is at its supply cap, so it cannot supply.` }
        : { id: 'market', status: 'ok', detail: `Venus accepts supply and withdrawals in ${market.symbol}.` })
      checks.push(cash === null ? { id: 'liquidity', status: 'unknown', detail: 'Venus free cash could not be read.' }
        : cash < (minAction > 0n ? minAction : 1n) ? { id: 'liquidity', status: 'blocked', detail: `Venus has too little free ${market.symbol} to pay a withdrawal out now.` }
        : { id: 'liquidity', status: 'ok', detail: `Venus has free ${market.symbol} for a withdrawal.` })
    }
  } else {
    const pool = String(x.p['pool']) as Address
    const window = num(x.p['twapWindow'])
    const maxDev = num(x.p['maxDeviation'])
    const [slot0, obs, liq] = await Promise.all([
      rc<readonly [bigint, number, number, number, number, number, boolean]>(pool, poolAbi, 'slot0'),
      window > 0 ? rc<readonly [readonly bigint[], readonly bigint[]]>(pool, poolAbi, 'observe', [[window, 0]]) : Promise.resolve(null),
      rc<bigint>(pool, poolAbi, 'liquidity'),
    ])
    if (!slot0) checks.push({ id: 'price', status: 'unknown', detail: 'The pool could not be read.' })
    else if (!obs) checks.push({ id: 'price', status: 'blocked', detail: 'The pool has not recorded enough price history for its time-weighted price. It cannot act until it has.' })
    else {
      const twap = twapTickOf(obs[0][0]!, obs[0][1]!, window)
      const dev = Math.abs(slot0[1] - twap)
      checks.push(dev > maxDev ? { id: 'price', status: 'blocked', detail: `The pool price moved ${dev} ticks from its ${window}-second average (limit ${maxDev}). It waits for the price to settle.` }
        : { id: 'price', status: 'ok', detail: `Pool price within ${maxDev} ticks of its ${window}-second average.` })
    }
    checks.push({ id: 'market', status: 'not_applicable', detail: 'PancakeSwap pools cannot be paused.' })
    checks.push(liq === null ? { id: 'liquidity', status: 'unknown', detail: 'Pool liquidity could not be read.' }
      : liq === 0n ? { id: 'liquidity', status: 'blocked', detail: 'The pool has no liquidity at the current price.' }
      : { id: 'liquidity', status: 'ok', detail: 'The pool has liquidity at the current price.' })
    if (x.kind === 'grid') {
      const quote = x.quote ?? null
      const order = big(x.p['orderQuote'])
      const minFill = BigInt(num(x.p['minFillBps']) || 10_000)
      const need = (order * minFill + 9_999n) / 10_000n
      const [bal, allow] = quote ? await Promise.all([erc20(quote, 'balanceOf', [x.owner]), erc20(quote, 'allowance', [x.owner, x.address])]) : [null, null]
      checks.push(bal === null ? { id: 'funding', status: 'unknown', detail: 'Wallet balance could not be read.' }
        : bal < need ? { id: 'funding', status: 'blocked', detail: 'Your wallet holds less than one buy order needs.' }
        : { id: 'funding', status: 'ok', detail: 'Your wallet holds enough for its next buy.' })
      checks.push(allow === null ? { id: 'allowance', status: 'unknown', detail: 'Allowance could not be read.' }
        : allow < need ? { id: 'allowance', status: 'blocked', detail: 'The allowance you gave it is below one buy order.' }
        : { id: 'allowance', status: 'ok', detail: 'It may draw its next buy from your wallet.' })
    } else {
      const holder = x.positionId ? await rc<Address>(V2[x.chainId].npm, npmAbi, 'ownerOf', [BigInt(x.positionId)]) : null
      checks.push(typeof holder !== 'string' ? { id: 'position', status: 'unknown', detail: 'Position owner could not be read.' }
        : holder.toLowerCase() !== x.address.toLowerCase() ? { id: 'position', status: 'blocked', detail: 'It no longer holds the position, so it cannot move it.' }
        : { id: 'position', status: 'ok', detail: 'It holds your position.' })
    }
  }
  return { canAct: summarizeChecks(checks), checks, blockNumber: blockNumber.toString(), readAt }
}

/** The blocked check ids, for owner alerts: a change in this list is what a message reports. */
export const blockedIds = (r: Readiness): CheckId[] => r.checks.filter((c) => c.status === 'blocked').map((c) => c.id)
