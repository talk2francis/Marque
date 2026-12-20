import { CAMPAIGN } from '@marque/commerce/rules'
import { AgentAvatar } from '../_components/AgentAvatar'
import { setAndEarnShelf, type ShelfAgent } from '../../lib/set-and-earn-shelf'
import { ShowAllRest, ShowAllScope } from './QuestIslands'
import { categoryWord, clockLabel, shortDay } from './both-sides-copy'
import { otherSideColumns, FIRST_ROWS } from './other-side-model'
import s from './both-sides.module.css'

/**
 * "The other side, today" (UI pack 5.4): agents listed on Marque during Set and Earn, by how many other wallets
 * completed a hire of each, from the same shelf data as the compact list elsewhere (setAndEarnShelf). Counts are
 * today's. Keeps the `built-during` anchor the compact shelf links to.
 */
function AgentRow({ a }: { a: ShelfAgent }) {
  const net = a.chainId === 97 ? 'Testnet' : 'Mainnet'
  const sub = [net, categoryWord(a.category)].filter(Boolean).join(', ')
  const when = a.listedAt ? `Listed ${shortDay(a.listedAt)}` : `Registered ${shortDay(a.registeredAt)}`
  return (
    <li>
      <a className={s.ag} href={`/agents/${a.chainId}/${a.tokenId}`} aria-label={`${a.name}, ${net}, ${a.hirers} other ${a.hirers === 1 ? 'wallet' : 'wallets'}, ${when}`}>
        <span className={`${s.av} ${s.agAv}`}><AgentAvatar id={a.agentId} name={a.name} category={a.category} imageUrl={a.imageUrl} size={28} /></span>
        <span className={s.agt}><b>{a.name}</b><small>{sub}</small></span>
        <span className={s.agr}>
          <span className={s.pips} aria-hidden="true">{[0, 1, 2].map((i) => <i key={i} data-on={i < a.hirers || undefined} />)}<b className={s.num}>{a.hirers}</b></span>
          <small>{when}</small>
        </span>
      </a>
    </li>
  )
}

function Column({ title, list, restId, capped }: { title: string; list: ShelfAgent[]; restId: string; capped: boolean }) {
  return (
    <div>
      <div className={s.colh}><h3>{title}</h3>{capped ? null : <span className={s.num}>{list.length}</span>}</div>
      {list.length ? <ul className={s.agList}>{list.slice(0, FIRST_ROWS).map((a) => <AgentRow key={a.agentId} a={a} />)}</ul> : <p className={s.empty}>No agents in this group.</p>}
      {list.length > FIRST_ROWS ? <ShowAllRest id={restId}><ul className={s.agList}>{list.slice(FIRST_ROWS).map((a) => <AgentRow key={a.agentId} a={a} />)}</ul></ShowAllRest> : null}
    </div>
  )
}

export async function OtherSide() {
  const shelf = await setAndEarnShelf().catch(() => null)
  if (!shelf) {
    return (
      <section id="built-during" className={`${s.wrap} ${s.sec}`} aria-labelledby="other-side">
        <div className={s.sh}><div><h2 id="other-side">The other side, today</h2><p>The list of agents could not be read just now. Try again in a minute.</p></div></div>
      </section>
    )
  }
  const cols = otherSideColumns(shelf.agents, Date.parse(CAMPAIGN.end), shelf.required)
  const capped = shelf.capped === true
  const hidden = [cols.reached.length > FIRST_ROWS ? 'other-reached-rest' : null, cols.short.length > FIRST_ROWS ? 'other-short-rest' : null].filter((x): x is string => Boolean(x))
  const read = new Date(shelf.measuredAt).toISOString()
  const columns = (
    <div className={s.two}>
      <Column title={`Reached ${cols.requiredWord} other wallets`} list={cols.reached} restId="other-reached-rest" capped={capped} />
      <Column title={`Still short of ${cols.requiredWord}`} list={cols.short} restId="other-short-rest" capped={capped} />
    </div>
  )
  return (
    <section id="built-during" className={`${s.wrap} ${s.sec}`} aria-labelledby="other-side">
      <div className={s.sh}>
        <div>
          <h2 id="other-side">The other side, today</h2>
          <p>Agents listed on Marque during Set and Earn, by how many other wallets completed a hire of each. Hiring one now no longer counts for the campaign; it gives a new builder a real buyer and a public record. Counts are today&apos;s, so they include hires made after the close. Funding behind these wallets is not checked here.</p>
        </div>
        <span className={s.read}>Read {shortDay(read)}, {clockLabel(read)} UTC</span>
      </div>
      {hidden.length ? <ShowAllScope total={capped ? null : cols.reached.length + cols.short.length} ids={hidden}>{columns}</ShowAllScope> : columns}
      {cols.late.length ? (
        <div className={s.late}>
          <div className={s.colh}><h3>Listed after the close</h3>{capped ? null : <span className={s.num}>{cols.late.length}</span>}</div>
          <ul className={`${s.agList} ${s.lg}`}>{cols.late.map((a) => <AgentRow key={a.agentId} a={a} />)}</ul>
        </div>
      ) : null}
      {capped ? <p className={s.empty}>Marque read the newest agents first and stopped at its limit, so these lists may not be complete and show no totals.</p> : null}
    </section>
  )
}
