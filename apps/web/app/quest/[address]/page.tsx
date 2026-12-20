import { notFound } from 'next/navigation'
import { BRAND } from '@marque/ui'
import { SiteHeader, SiteFooter } from '../../_components/SiteHeader'
import { QuestViewed } from '../QuestIslands'
import { QuestHero } from '../QuestHero'
import { BothSides } from '../BothSides'
import { OtherSide } from '../OtherSide'
import { QuestRecord } from '../QuestRecord'
import { boardInput } from '../board-data'
import { boardModel } from '../both-sides-model'
import { QUEST_ADDRESS } from '../../../lib/quest-api'
import s from '../both-sides.module.css'

export const dynamic = 'force-dynamic'

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params
  if (!QUEST_ADDRESS.test(address)) return { title: `Set and Earn · ${BRAND.name}` }
  return {
    title: `Set and Earn progress for ${short(address)} · ${BRAND.name}`,
    description: 'Hires recorded on BNB Chain\'s ERC-8183 escrow and the six build criteria, read from chain. Marketplaces that use their own escrow contracts are not visible here.',
  }
}

/** /quest/{address}: the same page for any wallet, with the input filled and that wallet's board; shareable. */
export default async function QuestAddressPage({ params, searchParams }: { params: Promise<{ address: string }>; searchParams: Promise<{ agent?: string | string[] }> }) {
  const { address } = await params
  if (!QUEST_ADDRESS.test(address)) notFound()
  const raw = (await searchParams).agent
  const wanted = typeof raw === 'string' && /^(56|97):\d{1,20}$/.test(raw) ? raw : null
  const input = await boardInput(address, wanted).catch(() => null)
  return (
    <>
      <SiteHeader active="quest" />
      <main className={s.page}>
        <QuestHero initial={address} />
        <QuestViewed />
        <div className={s.wrap}>
          {input
            ? <BothSides m={boardModel(input.q, input.extras, { readAt: input.readAt, agent: wanted, stale: input.stale })} switchAction={`/quest/${input.q.address}`} />
            : <p className={s.state} role="status">The record for {short(address)} could not be read from chain just now. Try again in a minute.</p>}
        </div>
        <OtherSide />
        <QuestRecord />
      </main>
      <SiteFooter />
    </>
  )
}
