import { campaignClock } from '@marque/commerce/rules'
import { QuestChecker } from './QuestIslands'
import { closeLabel, EXAMPLE_WALLET } from './both-sides-copy'
import s from './both-sides.module.css'

/** The Set and Earn hero (UI pack 5.2): status, title, lede, the checker and the example wallet. */
export function QuestHero({ initial }: { initial?: string }) {
  const closed = campaignClock(Date.now()).closed
  return (
    <section className={`${s.wrap} ${s.hero}`} aria-labelledby="quest-title">
      <div className={s.status}>
        <span className={s.closed}><i aria-hidden="true" />{closed ? 'Closed' : 'Closes'} {closeLabel()}</span>
        <span>BNB Chain decides who qualifies. Marque shows the record.</span>
      </div>
      <h1 id="quest-title" className={s.h1}>Hire three. <em>Get hired by three.</em></h1>
      <p className={s.lede}>Set and Earn asked for both sides of a market: three hires you make, on at least two marketplaces, and three hires your own agent receives from wallets you neither own nor fund. Check how any wallet did on each side.</p>
      <QuestChecker initial={initial} />
      <p className={s.hint}>Or open the <a className={s.hintLink} href={`/quest/${EXAMPLE_WALLET}`}>example wallet</a>. Read from BNB Chain&apos;s ERC-8183 escrow; marketplaces with their own contracts are not visible here.</p>
    </section>
  )
}
