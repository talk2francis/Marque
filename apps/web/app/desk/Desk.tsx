'use client'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { UNote } from '../_components/ui/UNote'
import { copyText } from '../../lib/clipboard'
import { saveWatched, watched, WATCH_EVENT } from '../../lib/local-watch'
import s from './desk.module.css'
import { amount, plural, price, shortAddress, usd, usdAbout } from '../positions/format'
import { HealthGauge, RangeGauge } from '../positions/Gauge'
import { GROUP_WORDS, gridBrief, groupNote, idleBrief, hiddenWords, readout, type Row, type Step, type Tone } from '../positions/readout'
import { StressCard, useScenarios } from '../positions/StressCard'
import { AgentCard, StepChip } from '../positions/StepAgent'
import { TARGET_HF, movesWithBnb, priceName, type Scenario, type StressModel } from '../positions/stress'
import type { StepAgents } from '../positions/agents'
import type { PositionsResponse } from '../positions/types'
import type { Brief } from '../../lib/brief'

/**
 * The Desk: an address and what it holds, read from chain (UI pack section 4, the Readout with the stress test).
 *
 * No wallet is needed anywhere here (AGENTS.md invariant 2): it takes an address, reads it through the positions API
 * at one block, and shows what is there. Every number comes from that read; a figure that cannot be worked out is
 * left out with the reason, never shown as a zero or a dash.
 */

const ReadWallet = dynamic(() => import('../positions/ReadWalletIsland'), { ssr: false, loading: () => null })

const ADDRESS = /^0x[a-fA-F0-9]{40}$/
/** A free BNB Chain approval checker on another site (orchestrator, 20 Dec 2026). The link carries no address. */
const APPROVAL_CHECKER = 'https://revoke.cash/token-approval-checker/bnb-chain'
const TONE: Record<Tone, string> = { risk: s.risk!, warn: s.warn!, ok: s.ok!, steel: s.steel!, quiet: s.quiet! }

/** Seconds since the read, ticking, so freshness is visible rather than claimed. */
function useAge(readAt: string | undefined) {
  const [age, setAge] = useState<number | null>(null)
  useEffect(() => {
    if (!readAt) return
    const tick = () => setAge(Math.max(0, Math.floor((Date.now() - new Date(readAt).getTime()) / 1000)))
    tick()
    const t = setInterval(tick, 1000)
    return () => clearInterval(t)
  }, [readAt])
  return age
}

const ageWords = (sec: number) => (sec < 90 ? `${sec} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} h`)
/** The dust floor as the page words it ("$1"). */
const dollars = (v: number) => '$' + String(v)
const feeWords =(fee: number) => `${String(Number((fee / 10_000).toFixed(4)))}%`

export interface DeskProps {
  initialAddress: string
  /** The best hireable agents per step category, read on the server (UI pack 4.7). */
  agents: StepAgents
  /** LOAN_LINE and DUST_USD from @marque/positions. */
  line: number
  dustUsd: number
  /** CHARTERS_PAUSED from lib/charters-pause. */
  chartersPaused: boolean
  samples: ReadonlyArray<{ label: string; addr: string }>
}

export function Desk({ initialAddress, agents, line, dustUsd, chartersPaused, samples }: DeskProps) {
  const router = useRouter()
  const [address, setAddress] = useState(initialAddress)
  const [input, setInput] = useState('')
  const [data, setData] = useState<PositionsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pct, setPct] = useState(0)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(['loan']))
  const [asking, setAsking] = useState(false)
  const [shared, setShared] = useState<'idle' | 'copied' | 'failed'>('idle')
  const age = useAge(data?.readAt)

  const load = useCallback(async (addr: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/v1/positions/${addr}`, { cache: 'no-store' })
      const json = (await res.json()) as PositionsResponse
      if (!res.ok) { setError(json.detail ?? json.error ?? 'Could not read that address.'); setData(null) }
      else { setData(json); setAddress(addr); setPct(0); setOpen(new Set(['loan'])) }
    } catch {
      setError('Could not reach the chain reader. Nothing is shown rather than something stale.')
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load(initialAddress) }, [initialAddress, load])

  const go = useCallback((addr: string) => {
    if (addr.toLowerCase() === initialAddress.toLowerCase()) void load(addr)
    else router.push(`/positions?addr=${addr}`, { scroll: false })
  }, [initialAddress, load, router])

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = input.trim()
    if (ADDRESS.test(trimmed)) go(trimmed)
    else setError('That is not a BNB Chain address. It starts with 0x and is 42 characters long.')
  }

  const ro = useMemo(() => (data ? readout(data, { line, dustUsd, approvals: null }) : null), [data, line, dustUsd])
  const stress = ro?.stress && movesWithBnb(ro.stress, dustUsd) ? ro.stress : null
  const sc = useScenarios(stress, pct, line)
  const moved = pct !== 0 && sc !== null
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const share = async () => {
    const ok = await copyText(`${window.location.origin}/positions?addr=${address}`)
    setShared(ok ? 'copied' : 'failed')
    setTimeout(() => setShared('idle'), 2500)
  }

  return (
    <>
      <form className={s.reader} onSubmit={submit}>
        <label className={s.input}>
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input placeholder="A BNB Chain address" aria-label="Address" value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} autoComplete="off" />
        </label>
        <button type="submit" className={`${s.b} ${s.pri}`}>Read chain</button>
        <button type="button" className={s.b} onClick={() => setAsking(true)} disabled={asking} aria-label="Read my wallet, read only">
          <span className={s.wLong}>Read my wallet, read only</span><span className={s.wShort}>Read my wallet</span>
        </button>
        {asking ? <ReadWallet onAddress={(a) => { setAsking(false); go(a) }} onCancel={() => setAsking(false)} /> : null}
      </form>
      {samples.length ? (
        <div className={s.samples}>
          <span className={s.k}>Or open a sample:</span>
          {samples.map((x) => (
            <a key={x.addr} href={`/positions?addr=${x.addr}`} aria-current={x.addr.toLowerCase() === address.toLowerCase() ? 'true' : undefined}>{x.label}</a>
          ))}
        </div>
      ) : null}

      <section className={s.read} aria-label="Reading">
        <div className={s.bar}>
          <div className={s.who}><b className={s.mono} title={address}>{shortAddress(address)}</b><span className={s.k}>BSC mainnet</span></div>
          {data ? (
            <div className={s.meta}>
              <span className={s.live}><span className={s.pulse} aria-hidden="true" /><span className={s.num}>Block {Number(data.blockNumber).toLocaleString('en-US')}</span></span>
              {age !== null ? <span>Read {ageWords(age)} ago</span> : null}
              <button type="button" className={`${s.b} ${s.bSm}`} onClick={share}>{shared === 'copied' ? 'Link copied' : shared === 'failed' ? 'Could not copy the link' : 'Share this reading'}</button>
            </div>
          ) : null}
        </div>

        {loading ? (
          <div className={s.skeleton} aria-live="polite">
            <span className={s.skRow} style={{ width: '62%' }} aria-hidden="true" />
            <span className={s.skRow} style={{ width: '88%' }} aria-hidden="true" />
            <span className={s.skRow} style={{ width: '46%' }} aria-hidden="true" />
            <span className={s.skStatus}>Reading the chain...</span>
          </div>
        ) : null}
        {error ? <p className={s.error} role="alert">{error}</p> : null}

        {ro && data && !loading ? (
          <>
            <div className={s.top}>
              <p className={s.verdict}>
                {ro.verdict.map((seg, i) => seg.tone === 'b' ? <b key={i}>{seg.t}</b> : seg.tone === 'risk' ? <b key={i} className={s.r}>{seg.t}</b> : <span key={i}>{seg.t}</span>)}
              </p>
              {ro.empty ? null : (
                <div className={`${s.sum} ${s.num}`}>
                  <div><span className={s.k}>Worth, after the loan</span><b>{usd(ro.summary.netUsd)}</b></div>
                  <div><span className={s.k}>Needs you</span><b className={ro.summary.needs ? s.r : s.q}>{ro.summary.needs ? plural(ro.summary.needs, 'position', 'positions') : 'None'}</b></div>
                  <div><span className={s.k}>Earning nothing</span><b className={ro.summary.idleCount ? undefined : s.q}>{ro.summary.idleCount ? usd(ro.summary.idleUsd) : 'Nothing'}</b></div>
                  <div><span className={s.k}>Hidden, under {dollars(dustUsd)}</span><b className={s.q}>{ro.summary.hidden ? hiddenWords(ro.summary.hidden) : 'None'}</b></div>
                </div>
              )}
            </div>
            {ro.missing.length ? (
              <p className={s.missing} role="status">Not counted, because its reader did not answer this time: {ro.missing.join(', ')}. Read again to include it.</p>
            ) : null}
            {ro.unvaluedRanges.length ? (
              <p className={s.missing} role="status">
                {ro.unvaluedRanges.length === 1 ? `A PancakeSwap range (${ro.unvaluedRanges[0]}) could not be valued` : `${ro.unvaluedRanges.length} PancakeSwap ranges (${listWords(ro.unvaluedRanges)}) could not be valued`}
                {' '}because no price was read for its tokens, so {ro.unvaluedRanges.length === 1 ? 'it is' : 'they are'} left out of every total.
              </p>
            ) : null}


            {ro.empty ? null : (
              <div className={s.grid}>
                {stress && sc ? <StressCard model={stress} pct={pct} setPct={setPct} line={line} scenario={sc.moved} now={sc.now} /> : null}
                <div className={s.list} aria-label="Positions">
                  {ro.groups.map((g) => (
                    <section key={g.group} className={`${s.grp} ${g.group === 'need' ? s.grpRisk : ''}`} aria-label={GROUP_WORDS[g.group].title}>
                      <div className={s.gh}>
                        <i className={TONE[GROUP_WORDS[g.group].tone]} aria-hidden="true" />
                        <h3>{GROUP_WORDS[g.group].title}</h3>
                        <span className={s.cnt}>{g.rows.length}</span>
                        <p>{groupNote(g)}</p>
                      </div>
                      {g.rows.map((row) => (
                        <RowView key={row.id} row={row} open={open.has(row.id)} onToggle={() => toggle(row.id)} moved={moved} sc={sc?.moved ?? null}
                          model={stress} agents={agents} address={address} chartersPaused={chartersPaused} />
                      ))}
                    </section>
                  ))}
                  {ro.groups.length === 0 ? <p className={s.quietLine}>No positions over {dollars(dustUsd)} on this address.</p> : null}
                </div>
                <Steps steps={ro.steps} agents={agents} address={address} hasLoan={ro.groups.some((g) => g.rows.some((r) => r.kind === 'loan'))} line={line} />
              </div>
            )}

            <div className={s.more}>
              {ro.dust.length ? (
                <span className={s.k}>
                  {ro.dust.length === 1 ? `1 balance under ${dollars(dustUsd)} is left out: ` : `${ro.dust.length} balances under ${dollars(dustUsd)} are left out: `}
                  {listWords(ro.dust.map((d) => `${amount(d.amount)} ${d.symbol}`))}.
                </span>
              ) : null}
              {ro.unpriced.length ? (
                <span className={s.k}>No on-chain price for {listWords(ro.unpriced.map((d) => `${amount(d.amount)} ${d.symbol}`))}, so {ro.unpriced.length === 1 ? 'it is' : 'they are'} left out.</span>
              ) : null}
              {ro.empty ? null : (
                <span className={s.k}>
                  Token approvals are not checked here, so they are not part of this reading.{' '}
                  <a className={s.link} href={APPROVAL_CHECKER} target="_blank" rel="noopener noreferrer">Check them on a free BNB Chain approval checker</a>
                  {' '}(another site; it does not get this address from us).
                </span>
              )}
              <a className={s.link} href="/pancakeswap">Ranges in depth: Pancake Desk</a>
              <a className={s.link} href={`/me?addr=${address}`}>Everything Marque holds on this address</a>
            </div>
          </>
        ) : null}
      </section>
    </>
  )
}

function listWords(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

const Chevron = ({ open }: { open: boolean }) => (
  <span className={`${s.chev} ${open ? s.chevOpen : ''}`} aria-hidden="true">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="m6 9 6 6 6-6" /></svg>
  </span>
)

function rowMoved(row: Row, sc: Scenario, model: StressModel): { at: string; pill: { text: string; tone: Tone } } {
  const pre = `At ${price(sc.bnbUsd)}: `
  switch (row.kind) {
    case 'loan':
      return {
        at: pre + (sc.hf === null ? 'no debt' : sc.loan === 'liquidated' ? 'Venus could liquidate it' : `health ${sc.hf.toFixed(2)}`),
        pill: sc.loan === 'liquidated' ? { text: 'Could be liquidated', tone: 'risk' } : sc.loan === 'under' ? { text: 'Under your line', tone: 'warn' } : { text: 'Safe', tone: 'ok' },
      }
    case 'range': {
      const i = model.lps.findIndex((l) => l.tokenId === row.range.model.tokenId)
      const r = i >= 0 ? sc.lps[i] : undefined
      if (!r) return { at: '', pill: row.pill }
      return { at: pre + usd(r.valueUsd), pill: r.inRange ? { text: 'In range', tone: 'ok' } : { text: 'Out of range', tone: 'warn' } }
    }
    case 'spot': return { at: pre + usd(row.spot.usd * sc.k), pill: row.pill }
    case 'supply': return { at: pre + (model.venus ? usd(model.venus.suppliedS + model.venus.suppliedV * sc.k) : usd(row.supply.usd)), pill: row.pill }
    default: return { at: pre + 'unchanged', pill: row.pill }
  }
}

function RowView({ row, open, onToggle, moved, sc, model, agents, address, chartersPaused }: {
  row: Row; open: boolean; onToggle: () => void; moved: boolean; sc: Scenario | null; model: StressModel | null
  agents: StepAgents; address: string; chartersPaused: boolean
}) {
  const m = moved && sc && model ? rowMoved(row, sc, model) : null
  const pill = m?.pill ?? row.pill
  const bodyId = `pos-${row.id}`
  return (
    <div className={s.row}>
      <button type="button" className={s.rh} aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggle}>
        <span className={s.n}><b>{row.name}</b><small>{row.sentence}</small></span>
        <span className={`${s.v} ${s.num}`}>
          <b className={row.kind === 'approvals' ? s.r : undefined}>{row.value}</b>
          <small>{m?.at ?? ''}</small>
        </span>
        <span className={`${s.pill} ${TONE[pill.tone]}`}><i aria-hidden="true" />{pill.text}</span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div className={s.body} id={bodyId}>
          <RowBody row={row} moved={moved} sc={sc} model={model} agents={agents} address={address} chartersPaused={chartersPaused} />
        </div>
      ) : null}
    </div>
  )
}

function Agents({ list, brief }: { list: StepAgents[keyof StepAgents]; brief: Brief }) {
  if (!list?.length) return null
  return <div className={s.agents}>{list.map((a) => <AgentCard key={a.agentId} agent={a} brief={brief} />)}</div>
}

function RowBody({ row, moved, sc, model, agents, address, chartersPaused }: {
  row: Row; moved: boolean; sc: Scenario | null; model: StressModel | null; agents: StepAgents; address: string; chartersPaused: boolean
}) {
  const atPrice = sc ? `At ${price(sc.bnbUsd)}` : ''
  if (row.kind === 'loan') {
    const l = row.loan
    const brief: Brief = { category: 'health_factor', address, targetHf: TARGET_HF }
    return (
      <>
        <HealthGauge hf={l.hf} line={l.line} target={TARGET_HF} borrowLimit={l.basis === 'borrow-limit'} ghost={moved && sc && sc.hf !== null ? { hf: sc.hf, text: atPrice } : null} />
        <div className={`${s.facts} ${s.num}`}>
          <div><span className={s.k}>Collateral</span><b>{usd(l.collateralUsd)}</b>{l.collateralWords ? <small>{l.collateralWords}</small> : null}</div>
          <div><span className={s.k}>Borrowed</span><b>{usd(l.borrowedUsd)}</b>{l.borrowedWords ? <small>{l.borrowedWords}</small> : null}</div>
          {l.liquidation ? (
            <div>
              <span className={s.k}>Venus could liquidate if BNB reaches</span><b className={s.r}>{price(l.liquidation.priceUsd)}</b>
              {l.bnbUsd !== null ? <small>{`${Math.abs(l.liquidation.movePct).toFixed(1)}% ${l.liquidation.movePct < 0 ? 'below' : 'above'} ${price(l.bnbUsd)}`}</small> : null}
            </div>
          ) : null}
        </div>
        <div className={s.two}>
          <Agents list={agents.health_factor} brief={brief} />
          <p className={s.ch}>
            Loan Guard can repay toward {TARGET_HF.toFixed(2)} for you whenever health drops under {l.line.toFixed(2)}. It cannot guarantee against liquidation.
            {chartersPaused ? ' New charters are paused while signing moves to a separate server.' : null}
            {chartersPaused ? null : <> <a className={s.link} href={`/charters/new?kind=loan&chain=56&account=${address}`}>Guard this loan</a></>}
          </p>
        </div>
      </>
    )
  }
  if (row.kind === 'idle') {
    const b = row.idle.best
    const brief = idleBrief(row.idle)
    return (
      <>
        {b ? (
          <div className={`${s.meter} ${s.num}`}>
            <div><span>Earning now</span><i><span style={{ width: '0%' }} /></i><b>$0</b></div>
            <div><span>At {b.netAprPct.toFixed(2)}% on {b.venue}</span><i><span style={{ width: '100%' }} /></i><b>{usdAbout(b.yearUsd)} a year</b></div>
          </div>
        ) : null}
        <p className={`${s.next} ${s.nextQuiet}`}>
          {b ? `Moving it costs about ${usd(b.costUsd)}${b.paybackDays !== null ? `, paid back in ${plural(b.paybackDays, 'day', 'days')}` : ''}. ` : 'No yield rate could be read just now. '}
          Its value never moves with BNB.
        </p>
        <Agents list={agents.yield} brief={brief} />
      </>
    )
  }
  if (row.kind === 'range') {
    const r = row.range, mm = r.model
    const dollar = mm.lowUsd !== null && mm.highUsd !== null && mm.nowUsd !== null
    const i = model ? model.lps.findIndex((l) => l.tokenId === mm.tokenId) : -1
    const movedLp = moved && sc && i >= 0 ? sc.lps[i] : undefined
    const ghostValue = movedLp ? (dollar ? movedLp.volatileUsd : movedLp.pool) : null
    const brief: Brief = { category: 'rebalancing', positionId: mm.tokenId, address }
    return (
      <>
        <RangeGauge
          low={dollar ? mm.lowUsd! : mm.a} high={dollar ? mm.highUsd! : mm.b} now={dollar ? mm.nowUsd! : mm.p0}
          lowText={r.low} highText={r.high} nowText={r.now}
          label={`${r.priceWord} at ${r.now}, ${r.side === 'in' ? 'inside' : r.side === 'below' ? 'below' : 'above'} the range ${r.low} to ${r.high}`}
          ghost={ghostValue !== null && ghostValue !== undefined ? { value: ghostValue, text: dollar ? `At ${price(ghostValue)}` : `At ${ghostValue.toPrecision(4)}` } : null}
        />
        <div className={`${s.facts} ${s.num}`}>
          <div><span className={s.k}>Holds</span><b>{r.holds}</b></div>
          <div><span className={s.k}>Fees not yet collected</span><b>{usd(r.feesUsd)}</b></div>
          {r.side === 'in' ? <div><span className={s.k}>Through the range</span><b>{Math.round(mm.rangePosition * 100)}%</b></div> : null}
        </div>
        <p className={`${s.next} ${r.side === 'in' ? s.nextQuiet : ''}`}>
          {r.side === 'in'
            ? `PancakeSwap v3, ${feeWords(r.model.fee)} pool. It stops earning if ${r.priceWord} leaves ${r.low} to ${r.high}.`
            : `PancakeSwap v3, ${feeWords(r.model.fee)} pool, ${r.low} to ${r.high}. Re-centre around ${r.now}, or wait for ${r.priceWord} to reach ${r.side === 'below' ? r.low : r.high}.`}
        </p>
        <Agents list={agents.rebalancing} brief={brief} />
      </>
    )
  }
  if (row.kind === 'supply') {
    return <p className={`${s.next} ${s.nextQuiet}`}>It stays supplied on Venus. Nothing is borrowed against it, so there is no health to watch.</p>
  }
  if (row.kind === 'spot') {
    const bnb = priceName(row.spot.symbol) === 'BNB'
    return (
      <>
        <p className={`${s.next} ${s.nextQuiet}`}>
          {bnb ? 'It moves one for one with BNB. ' : `Its value moves with the ${row.spot.symbol} price. `}
          A grid buys a little lower and sells a little higher inside a band you set.
        </p>
        <Agents list={agents.grid} brief={gridBrief(row.spot)} />
      </>
    )
  }
  return (
    <>
      <p className={s.next}>You revoke it from your own wallet, for a few cents of gas. Marque only reads this address.</p>
      <Agents list={agents.security} brief={{ category: 'security', token: row.token }} />
    </>
  )
}

function Steps({ steps, agents, address, hasLoan, line }: { steps: Step[]; agents: StepAgents; address: string; hasLoan: boolean; line: number }) {
  const withAgents = steps.map((st) => ({ st, agent: agents[st.category]?.[0] ?? null }))
  return (
    <aside className={`${s.card} ${s.steps}`} aria-labelledby="pos-steps">
      <h2 id="pos-steps">Do these, in order</h2>
      {steps.length ? (
        <>
          <p className={s.lead}>The agent for each step, at today&apos;s live price.</p>
          <ol className={s.stepList}>
            {withAgents.map(({ st, agent }, i) => (
              <li key={st.rowId}>
                <span className={s.stepNum}>{i + 1}</span>
                <div>
                  <p>{st.parts.map((p, j) => (p.b ? <b key={j}>{p.t}</b> : <span key={j}>{p.t}</span>))}</p>
                  {agent ? <StepChip agent={agent} brief={st.brief} /> : null}
                </div>
              </li>
            ))}
          </ol>
          {withAgents.some((x) => x.agent) ? (
            <div className={s.fee}><UNote className={s.uNote} /><p className={s.uNote}>Each price is plus the BNB Chain network fee.</p></div>
          ) : null}
        </>
      ) : <p className={s.lead}>Nothing needs doing on this address today.</p>}
      <Watch address={address} hasLoan={hasLoan} line={line} />
    </aside>
  )
}

/** "Watch this address" (UI pack 4.8): the device's watch list (lib/local-watch), which My Marque reads. */
function Watch({ address, hasLoan, line }: { address: string; hasLoan: boolean; line: number }) {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    const sync = () => setOn(watched().some((w) => w.address.toLowerCase() === address.toLowerCase()))
    sync()
    window.addEventListener(WATCH_EVENT, sync)
    return () => window.removeEventListener(WATCH_EVENT, sync)
  }, [address])
  const toggle = () => {
    const list = watched().filter((w) => w.address.toLowerCase() !== address.toLowerCase())
    saveWatched(on ? list : [{ address, hfBelow: line, lpNearPct: 5, idle: false, addedAt: new Date().toISOString() }, ...list])
  }
  return (
    <div className={s.watch}>
      <span>
        {on
          ? <>In your watch list on this device. <a className={s.link} href="/me">My Marque</a>{hasLoan ? ` lists it under Today if its health falls under ${line.toFixed(2)}, while a Marque tab is open.` : ' shows it with your other watched addresses.'}</>
          : 'Keep this address in your watch list.'}
      </span>
      <button type="button" className={`${s.b} ${s.bWatch}`} onClick={toggle} disabled={on === null} aria-pressed={on === true}>
        {on ? 'Stop watching' : 'Watch this address'}
      </button>
    </div>
  )
}
