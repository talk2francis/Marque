import { NextResponse } from 'next/server'
import { clientKey, checkWindow } from '../../../../lib/limits'
import { QUEST_ADDRESS } from '../../../../lib/quest-api'
import { boardInput } from '../../board-data'

export const dynamic = 'force-dynamic'

/**
 * GET /quest/{address}/board: the Both sides board's inputs for the wallet this browser checked last (/quest renders it
 * in the browser, since only the browser knows that wallet). The same read-only data as /quest/{address}; no paying
 * wallet's address is included. 60 requests a minute per client, like the quest API.
 */
export async function GET(req: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params
  const noStore = { 'Cache-Control': 'no-store' }
  if (!QUEST_ADDRESS.test(address)) return NextResponse.json({ error: 'bad_request' }, { status: 400, headers: noStore })
  const limit = checkWindow('quest-board', clientKey(req.headers), 60, 60_000, 'The board allows 60 requests a minute per client.')
  if (!limit.ok) return NextResponse.json({ error: 'rate_limited' }, { status: 429, headers: { ...noStore, 'Retry-After': String(limit.retryAfterSeconds ?? 60) } })
  const agent = new URL(req.url).searchParams.get('agent')
  const input = await boardInput(address, agent && /^(56|97):\d{1,20}$/.test(agent) ? agent : null).catch(() => null)
  if (!input) return NextResponse.json({ error: 'unavailable' }, { status: 503, headers: noStore })
  return NextResponse.json(input, { headers: noStore })
}
