import { BRAND } from '@marque/ui'
import { SiteHeader, SiteFooter } from '../_components/SiteHeader'
import { QuestHero } from './QuestHero'
import { QuestHome } from './QuestHome'
import { OtherSide } from './OtherSide'
import { QuestRecord } from './QuestRecord'
import s from './both-sides.module.css'

export const metadata = {
  title: `Set and Earn checker · ${BRAND.name}`,
  description: 'Check any wallet against BNB Chain Set and Earn: hires recorded on BNB Chain\'s ERC-8183 escrow on mainnet and testnet, and the six build criteria. Marketplaces that use their own escrow contracts are not visible here.',
}
export const revalidate = 300

/** /quest: the hero, the board for the wallet this browser checked last (if any), the other side, the record. */
export default function QuestPage() {
  return (
    <>
      <SiteHeader active="quest" />
      <main className={s.page}>
        <QuestHero />
        <QuestHome />
        <OtherSide />
        <QuestRecord />
      </main>
      <SiteFooter />
    </>
  )
}
