import { AgentAvatar } from '../_components/AgentAvatar'
import { ShareRecord } from './QuestIslands'
import { countNote, SEE } from './both-sides-copy'
import type { BoardModel, BuildRow, MadeCard, MissingCard, ReceivedCard, SpineRow, Status } from './both-sides-model'
import s from './both-sides.module.css'

/**
 * Set and Earn "Both sides" (UI pack 5.3): one board for one wallet. Presentational only, so the server page
 * (/quest/{address}) and the browser (/quest, the wallet this browser checked last) render the same model. The verdict
 * is a polite live region; the spine is an ordered list in date order with Close last.
 */

function Tick() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.3"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
}
function Cross() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.3"><path d="M6 6l12 12M18 6 6 18" /></svg>
}
function StatusWord({ status }: { status: Status }) {
  return <span className={s[status.tone]}>{status.tone === 'ok' ? <Tick /> : status.tone === 'no' ? <Cross /> : null}{status.word}</span>
}

function Made({ c }: { c: MadeCard }) {
  return (
    <div className={s.slot} data-side="left" data-out={c.out || undefined}>
      <span className={s.side}>You hired</span>
      <span className={s.av}><AgentAvatar id={c.avatarId} name={c.name} reference={c.reference} imageUrl={c.imageUrl} size={44} /></span>
      <div className={s.sb}>
        <div className={s.st1}><b>{c.name}</b><StatusWord status={c.status} /></div>
        <small>{c.line}</small>
        <div className={s.meta}>
          <span>{c.market ? `on ${c.market}` : 'Marketplace not recorded'}</span>
          {c.price ? <span className={`${s.pr} ${s.num}`}>{c.price}</span> : null}
          <a className={`${s.link} ${s.tap}`} href={c.receipt}>Receipt</a>
        </div>
        {c.builderWallets !== null ? (
          <p className={s.help}><span className={s.hd} aria-hidden="true" /><b>Also counted for its builder.</b> One of its {c.builderWallets} other {c.builderWallets === 1 ? 'wallet' : 'wallets'} with a completed hire.</p>
        ) : null}
      </div>
    </div>
  )
}

function Received({ c, agent }: { c: ReceivedCard; agent: string }) {
  return (
    <div className={s.slot} data-side="right" data-out={c.out || undefined}>
      <span className={s.side}>{agent} was hired</span>
      <span className={s.wal} aria-hidden="true">{c.ordinal ?? ''}</span>
      <div className={s.sb}>
        <div className={s.st1}><b>{c.title}</b><StatusWord status={c.status} /></div>
        <small>{c.line}</small>
        <div className={s.meta}>
          <span>{c.network}</span>
          {c.price ? <span className={`${s.pr} ${s.num}`}>{c.price}</span> : null}
          <a className={`${s.link} ${s.tap}`} href={c.receipt}>Receipt</a>
        </div>
      </div>
    </div>
  )
}

function Missing({ c, agent }: { c: MissingCard; agent: string | null }) {
  return (
    <div className={s.slot} data-side={c.side} data-empty="">
      <span className={s.side}>{c.side === 'left' ? 'You hired' : `${agent ?? 'Your agent'} was hired`}</span>
      {c.side === 'right' ? <span className={s.wal} data-miss="" aria-hidden="true">{c.ordinal}</span> : null}
      <div className={s.sb}>
        <div className={s.st1}><b>{c.title}</b><StatusWord status={{ word: 'Missing', tone: 'no' }} /></div>
        {c.line ? <small>{c.line}</small> : null}
      </div>
    </div>
  )
}

function Row({ r, agent }: { r: SpineRow; agent: string | null }) {
  if (r.kind === 'close') {
    const side = r.left.length && r.right.length ? 'both' : r.left.length ? 'l' : r.right.length ? 'r' : 'none'
    return (
      <li className={s.row}>
        <div className={s.node} data-node={r.node} data-side={side}>
          <b aria-hidden="true" /><span>Close</span>
          {side === 'both' ? <><i className={s.il} aria-hidden="true" /><i className={s.ir} aria-hidden="true" /></> : side !== 'none' ? <i aria-hidden="true" /> : null}
        </div>
        {r.left.length ? <div className={`${s.cardL} ${s.stack}`}>{r.left.map((c) => <Missing key={`l${c.ordinal}`} c={c} agent={agent} />)}</div> : null}
        {r.right.length ? <div className={`${s.cardR} ${s.stack}`}>{r.right.map((c) => <Missing key={`r${c.ordinal}`} c={c} agent={agent} />)}</div> : null}
      </li>
    )
  }
  const left = r.card.side === 'left'
  return (
    <li className={s.row}>
      <div className={s.node} data-node={r.node} data-side={left ? 'l' : 'r'}>
        <b aria-hidden="true" /><span><time dateTime={r.at}>{r.date}</time></span><i aria-hidden="true" />
      </div>
      <div className={left ? s.cardL : s.cardR}>
        {r.card.side === 'left' ? <Made c={r.card} /> : <Received c={r.card} agent={agent ?? 'Your agent'} />}
      </div>
    </li>
  )
}

function Build({ rows }: { rows: BuildRow[] }) {
  return (
    <>
      {rows.map((r) => (
        <div key={r.key} className={s.br}>
          {r.tone === 'unseen' ? <span className={s.nv} aria-hidden="true">?</span> : r.tone === 'ok' ? <span className={s.ok}><Tick /></span> : r.tone === 'no' ? <span className={s.no}><Cross /></span> : <span className={s.nv} aria-hidden="true" />}
          <div><b>{r.title}</b><small>{r.reason}</small></div>
          <em data-tone={r.tone}>{r.word}</em>
        </div>
      ))}
    </>
  )
}

/** `switchAction` is where the "Other agents from this wallet" form goes (a plain GET, so it works without script). */
export function BothSides({ m, switchAction }: { m: BoardModel; switchAction: string }) {
  const v = m.verdict
  const count = (n: number | null) => n === null
    ? <span className={s.cntNone}>Shown, never counted</span>
    : <span className={`${s.cnt} ${s.num}`}>{n}<small>of 3</small></span>
  return (
    <section className={s.board} aria-labelledby="board-who">
      <div className={s.bh}>
        <b id="board-who" title={m.address}>{m.short}</b>
        <span className={s.read}>{m.readLine}</span>
        <ShareRecord address={m.address} />
      </div>
      <div className={s.verdictBox} aria-live="polite">
        <p className={s.verdict}>{v.lead} <em>{v.em}</em></p>
        {v.line ? <p className={s.vsub}>{v.forge ? <a className={s.link} href="/builders">{v.line}</a> : v.line}</p> : null}
      </div>
      <div className={s.cols}>
        <div className={s.ch}><h3>{m.left.title}</h3><p>{m.left.sub}</p>{count(m.left.count)}</div>
        <div className={s.spineH}>In date order,<br />each a job in escrow</div>
        <div className={`${s.ch} ${s.chR}`}>
          <h3>{m.right.title}</h3><p>{m.right.sub}</p>{m.right.agentName ? count(m.right.count) : null}
          {m.agents.length ? (
            <form className={s.switch} method="get" action={switchAction}>
              <label htmlFor="board-agent">Other agents from this wallet</label>
              <select id="board-agent" name="agent" defaultValue={m.agents.find((a) => a.selected)?.key}>
                {m.agents.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
              </select>
              <button type="submit" className={s.btn}>Show</button>
            </form>
          ) : null}
        </div>
      </div>
      <div className={s.rows}>
        <span className={s.spine} aria-hidden="true" />
        <ol className={s.list} aria-label="Every hire, in date order">
          {m.rows.map((r) => <Row key={r.key} r={r} agent={m.right.agentName} />)}
        </ol>
      </div>
      {m.notes.length ? <ul className={s.notes}>{m.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
      <div className={s.foot}>
        <div className={s.fl}>
          <b>{m.foot.marketsTitle}</b>
          <p>{m.foot.marketsLine}</p>
          <div className={s.br}>
            <span className={s.nv} aria-hidden="true">?</span>
            <div><b>Registered with BNB Chain</b><small>Marque cannot see BNB Chain&apos;s sign-up list. Check the confirmation BNB Chain sent you.</small></div>
            <em>Not visible here</em>
          </div>
          <p className={s.cn}>{countNote()}</p>
        </div>
        <span />
        <div className={s.fr}>
          <b>The rest of the build</b>
          {m.foot.build ? <Build rows={m.foot.build} /> : <p className={s.cn}>This wallet owns no ERC-8004 agent on BSC mainnet or testnet. <a className={s.link} href="/builders">Build one in Agent Forge</a>.</p>}
        </div>
      </div>
      <div className={s.see}>
        <div><b>What this page can see</b><p>{SEE.can}</p></div>
        <div><b>What it cannot see</b><p>{SEE.cannot}</p></div>
      </div>
    </section>
  )
}
