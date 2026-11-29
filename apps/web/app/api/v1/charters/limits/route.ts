import { NextResponse, type NextRequest } from 'next/server'
import { isAddress } from 'viem'
import { CHARTER_CHAINS, isCharterChain, type CharterKind } from '@marque/charters'
import { listChartersV2 } from '../../../../../lib/charters-v2'
import { BETA_CAPS, BETA_NOTE, RANGE_NEW_GRANTS, WALLET_CAP_USD, betaRefusal, exposureOf } from '../../../../../lib/charter-limits'

export const dynamic = 'force-dynamic'

const KINDS = new Set<CharterKind>(['loan', 'yield', 'grid', 'range'])

/**
 * GET /api/v1/charters/limits?chain=56&owner=0x..[&kind=loan&amount=40]: the beta limits (E1 to E5) and what the
 * owner's armed Charters on that network can already spend. With kind and amount it also answers whether that new
 * grant is allowed, so the builder and any API client get the same refusal. Interface limits only, not on chain.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const chain = Number(sp.get('chain'))
  const owner = sp.get('owner') ?? ''
  if (!isCharterChain(chain) || !isAddress(owner)) return NextResponse.json({ error: 'bad_request', detail: 'Give chain=56 or 97 and an owner address.' }, { status: 400 })
  const kind = sp.get('kind') as CharterKind | null
  const amount = sp.get('amount') === null ? null : Number(sp.get('amount'))
  if (kind !== null && !KINDS.has(kind)) return NextResponse.json({ error: 'bad_request', detail: 'kind is loan, yield, grid or range.' }, { status: 400 })
  if (amount !== null && !(Number.isFinite(amount) && amount >= 0)) return NextResponse.json({ error: 'bad_request', detail: 'amount is a number of stablecoin units.' }, { status: 400 })
  const markets = CHARTER_CHAINS[chain].markets
  const decimalsOf = (token: unknown) => markets.find((m) => typeof token === 'string' && (m.vToken.toLowerCase() === token.toLowerCase() || m.token.toLowerCase() === token.toLowerCase()))?.decimals ?? 18
  let armed: number | null = null
  let charters: Array<{ address: string; kind: CharterKind; canSpend: number }> = []
  try {
    const r = await listChartersV2({ chainId: chain, owner, state: 'armed', limit: 50 })
    charters = r.charters.map((c) => {
      const p = ((c.params['p'] ?? {}) as Record<string, unknown>)
      const token = c.kind === 'loan' ? p['vDebt'] : c.kind === 'yield' ? p['vToken'] : c.pool?.quote
      return { address: c.address, kind: c.kind, canSpend: exposureOf({ kind: c.kind, params: { ...c.params, tipBudget: c.tipBudget } }, decimalsOf(token)) }
    })
    armed = charters.reduce((n, c) => n + c.canSpend, 0)
  } catch {
    armed = null
  }
  // If the armed set cannot be read, a new grant is refused rather than allowed past the wallet cap.
  const refusal = kind === null ? undefined
    : armed === null ? 'Your armed Charters could not be read just now, so the per-wallet limit cannot be checked. Try again in a minute.'
      : betaRefusal(kind, amount ?? 0, armed)
  return NextResponse.json({
    chainId: chain, owner, caps: BETA_CAPS, walletCap: WALLET_CAP_USD, rangeNewGrants: RANGE_NEW_GRANTS, note: BETA_NOTE,
    armed, charters, ...(kind === null ? {} : { kind, amount: amount ?? 0, allowed: refusal === null, refusal }),
    readAt: new Date().toISOString(),
  }, { status: refusal ? 422 : 200, headers: { 'Cache-Control': 'no-store' } })
}
