import { teamWallets } from '@marque/commerce'
import { CLOSE_RECORD, closeFileUrl } from '../../lib/close-record'
import { notCountedRules } from './both-sides-copy'
import { recordCards, recordHeads, type RecordRow } from './record-figures'
import s from './both-sides.module.css'

/**
 * "Both sides of the record at the close" and "Both sides still work" (UI pack 5.4). Every number on the record cards
 * comes from CLOSE_RECORD.figures; the team rule's count is teamWallets() today.
 */
function Card({ head, rows }: { head: { title: string; sub: string }; rows: RecordRow[] }) {
  if (!rows.length) return null
  return (
    <div className={s.rh}>
      <h3>{head.title}</h3>
      <p>{head.sub}</p>
      {rows.map((r) => <div key={r.label} className={s.rr}><b>{r.value}</b><span>{r.label}<small>{r.small}</small></span></div>)}
    </div>
  )
}

export function QuestRecord() {
  const cards = recordCards(CLOSE_RECORD.figures)
  let team: number | null = null
  try { team = teamWallets().length } catch { team = null }
  const rules = notCountedRules(team)
  return (
    <>
      <section className={`${s.wrap} ${s.sec}`} aria-labelledby="record-close">
        <div className={s.sh}>
          <div><h2 id="record-close">Both sides of the record at the close</h2><p>{cards.intro}</p></div>
          <span className={s.shLinks}>
            <a className={`${s.link} ${s.tap}`} href="/proof#record-at-close">The record files</a>
            <a className={`${s.link} ${s.tap}`} href={closeFileUrl('SHA256SUMS')}>Their checksums</a>
          </span>
        </div>
        <div className={`${s.rec} ${s.num}`}>
          <Card head={recordHeads.hiring} rows={cards.hiring} />
          <Card head={recordHeads.checking} rows={cards.checking} />
        </div>
        <h3 className={s.rh3}>When a hire is not counted</h3>
        <ul className={s.rules}>{rules.map((r) => <li key={r.title}><b>{r.title}</b><small>{r.small}</small></li>)}</ul>
      </section>
      <section className={`${s.wrap} ${s.sec}`} aria-labelledby="still-work">
        <div className={s.sh}><div><h2 id="still-work">Both sides still work</h2><p>The window has closed. Hiring and getting hired go on every day, on the record.</p></div></div>
        <nav className={s.after} aria-label="Both sides still work">
          <a href="/register?lane=practice"><b>Hire on BSC testnet, free</b><span>Use test tokens, then check the agent&apos;s answer against the chain.</span><em className={s.btn}>Start practising</em></a>
          <a href="/builders"><b>Get your agent hired</b><span>Build it in Agent Forge, publish its card and run the six checks.</span><em className={s.btn}>Open Agent Forge</em></a>
          <a href="/proof"><b>Read every job</b><span>Outside and team jobs, each with its receipt.</span><em className={s.btn}>Read every job</em></a>
        </nav>
      </section>
    </>
  )
}
