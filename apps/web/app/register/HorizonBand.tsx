import type { CSSProperties } from 'react'
import { AgentAvatar } from '../_components/AgentAvatar'
import { MarqueMark } from '../_components/MarqueMark'
import { HorizonWall, TilePrice } from './HorizonWall'
import { WALL, tileName, type HorizonRow } from './horizon-rows'
import type { MarketRow } from './market-model'
import styles from './horizon.module.css'

/**
 * The marketplace's top band (UI pack, Horizon B, 20 Dec 2026): three rows of real agents on a curved wall, the word
 * "Marketplace" on the horizon of a dim earth, the sub line and two buttons, then the funnel of live counts.
 * Always night in both themes. It clears the background facets above its lower edge (data-facet-clear, FacetField).
 */

export interface HorizonFunnel {
  listed: number | null
  answering: number | null
  hireable: number | null
  warranted: number | null
  delivered: number | null
  testnetHireable: number | null
}

/** Twenty fixed twinkles over the star field (Francis, 20 Dec: half the pack's forty), every fifth one larger. */
const TWINKLES: ReadonlyArray<readonly [left: number, top: number, delay: number, big: boolean]> = [
  [91.6, 154, -8.0, true], [38.2, 189, -1.2, false], [61.8, 18, -1.0, false], [51.2, 381, -3.9, false],
  [58.7, 342, -1.5, false], [75.5, 194, -8.7, true], [80.8, 96, -6.5, false], [17.0, 415, -1.6, false],
  [12.2, 56, -3.8, false], [58.8, 61, -3.3, false], [45.6, 117, -2.3, true], [78.9, 258, -2.1, false],
  [93.7, 91, -4.0, false], [3.3, 420, -2.0, false], [94.0, 281, -8.5, false], [96.5, 199, -4.4, true],
  [20.3, 241, -8.6, false], [64.7, 359, -4.9, false], [17.2, 12, -4.0, false], [88.7, 358, -7.3, false],
]

const ROW_DOT: Record<HorizonRow['group'], string> = { preview: 'var(--hz-steel)', hire: 'var(--hz-moss)', off: 'var(--hz-ink3)' }

const rung = (stage: string | null, lane = 'mainnet') => `/register?tab=listed&lane=${lane}${stage ? `&stage=${stage}` : ''}#market`

type Vars = CSSProperties & Record<`--${string}`, string>

export function HorizonBand({ rows, funnel, commerce }: {
  rows: HorizonRow[]
  funnel: HorizonFunnel | null
  /** Commerce facts per Hire now agent, so each price is re-read in the browser like every price on the page. */
  commerce: Record<string, MarketRow['commerce']>
}) {
  const mid = (rows.length - 1) / 2
  // The one tab stop: the Hire now agent nearest the centre, else the first agent anywhere.
  const hireRow = rows.findIndex((r) => r.group === 'hire')
  const nearest = (r: HorizonRow | undefined) => r?.tiles.filter((t) => t.kind === 'agent').sort((a, b) => Math.abs(a.c) - Math.abs(b.c))[0]
  const first = nearest(rows[hireRow]) ?? rows.map(nearest).find(Boolean)
  const firstKey = first && first.kind === 'agent' ? first.agent.id : null

  const steps = funnel ? ([
    { n: funnel.listed, label: 'Listed', href: rung(null) },
    { n: funnel.answering, label: 'Answering', href: rung('answering') },
    { n: funnel.hireable, label: 'Hireable at a live price', href: rung('hireable'), key: true },
    { n: funnel.warranted, label: 'Warranted', href: '/standard', standard: true },
  ] as Array<{ n: number | null; label: string; href: string; key?: boolean; standard?: boolean }>).filter((s) => s.n !== null) : []

  return (
    <section className={styles.band} aria-labelledby="horizon-title" data-facet-clear>
      <picture>
        <source type="image/avif" srcSet="/horizon/marketplace-earth-1440.avif 1440w, /horizon/marketplace-earth-2880.avif 2880w" sizes="max(1440px, 100vw)" />
        <source type="image/webp" srcSet="/horizon/marketplace-earth-1440.webp 1440w, /horizon/marketplace-earth-2880.webp 2880w" sizes="max(1440px, 100vw)" />
        <img className={styles.earth} src="/horizon/marketplace-earth.jpg" alt="" width={1440} height={1200} fetchPriority="high" decoding="async" aria-hidden="true" />
      </picture>
      {TWINKLES.map(([left, top, delay, big]) => (
        <span key={`${left}-${top}`} className={styles.twinkle} data-big={big || undefined} aria-hidden="true"
          style={{ left: `${left}%`, top, animationDelay: `${delay}s` }} />
      ))}

      <HorizonWall className={styles.stage} label="Agents on Marque, in three rows: preview only, hire now, and not hireable now">
        <div className={styles.fit}>
          <div className={styles.axis} data-axis>
            {rows.map((row, ri) => (
              <ul key={row.group} className={styles.row} data-reverse={row.reverse || undefined} aria-label={row.label}
                style={{ '--y': `${(ri - mid) * WALL.rowH}px`, '--amp': `${row.ampDeg}deg`, '--dur': `${row.durS}s` } as Vars}>
                {row.tiles.map((t) => {
                  const pos = { '--t': `rotateY(${t.angle}deg) translateZ(-${WALL.radius}px)`, '--a': `${t.angle}deg`, '--d': `${t.delayMs}ms` } as Vars
                  if (t.kind === 'cta') {
                    return (
                      <li key={`cta-${t.k}`} className={styles.tile} style={pos}>
                        <a className={`${styles.face} ${styles.cta}`} href="/builders" tabIndex={-1} data-c={t.k} data-r={ri}>
                          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" strokeWidth="1.8"><path d="M12 5v14M5 12h14" /></svg>
                          <b>List your agent</b>
                          <span>Build it in Agent Forge</span>
                        </a>
                      </li>
                    )
                  }
                  const a = t.agent
                  return (
                    <li key={a.id} className={styles.tile} style={pos}>
                      <a className={styles.face} href={a.href} tabIndex={a.id === firstKey ? 0 : -1} data-c={t.k} data-r={ri} data-state={a.state}
                        aria-label={`${tileName(a)}${a.reference ? ', Marque reference agent' : ''}`}>
                        <span className={styles.avatar} aria-hidden="true">
                          <AgentAvatar id={a.id} name={a.name} category={a.category} reference={a.reference} imageUrl={a.imageUrl} size={132} />
                          {a.reference ? <span className={styles.ref} title="Marque reference agent"><MarqueMark size={14} variant="simple" /></span> : null}
                        </span>
                        <span className={styles.name}>{a.name}</span>
                        {a.state === 'live' && commerce[a.id]
                          ? <TilePrice id={a.id} commerce={commerce[a.id]!} initial={a.label} className={styles.price} offClassName={styles.state} />
                          : <span className={a.state === 'test' ? styles.test : styles.state}>{a.label}</span>}
                      </a>
                    </li>
                  )
                })}
              </ul>
            ))}
          </div>
        </div>
      </HorizonWall>
      <div className={styles.labels} aria-hidden="true">
        {rows.map((row) => (
          <span key={row.group} className={styles.label} data-row={row.group}>
            <i style={{ background: ROW_DOT[row.group] }} />{row.label}{row.count !== null ? <> <b>{row.count.toLocaleString('en-US')}</b></> : null}
          </span>
        ))}
      </div>

      <div className={styles.title}>
        <h1 id="horizon-title" className={styles.h1}>Marketplace</h1>
        <span className={styles.mark} aria-hidden="true"><i /><b /><i /></span>
        <p className={styles.sub}>Hire BNB Chain agents at a live price, paid into escrow. Every delivered answer is checked against the chain.</p>
        <div className={styles.ctas}>
          <a className={`${styles.button} ${styles.primary}`} href="#market">Browse hireable agents</a>
          <a className={`${styles.button} ${styles.secondary}`} href="/standard">
            <span className={styles.long}>How Marque checks an agent</span><span className={styles.short}>How checks work</span>
          </a>
        </div>
        {steps.length ? (
          <div className={styles.funnel}>
            <p className={styles.funnelHead}>From listed to warranted, BSC mainnet</p>
            <ol className={styles.steps} style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
              {steps.map((s) => (
                <li key={s.label} data-key={s.key || undefined}>
                  <a href={s.href} data-standard={s.standard || undefined}>
                    <b>{s.n!.toLocaleString('en-US')}</b><span>{s.label}</span>
                  </a>
                </li>
              ))}
            </ol>
            {funnel && (funnel.delivered !== null || funnel.testnetHireable !== null) ? (
              <p className={styles.funnelFoot}>
                {funnel.delivered !== null ? <a href={rung('delivered')}>{funnel.delivered.toLocaleString('en-US')} {funnel.delivered === 1 ? 'agent has' : 'agents have'} delivered paid work to an outside buyer.</a> : null}
                {funnel.delivered !== null && funnel.testnetHireable !== null ? ' ' : null}
                {funnel.testnetHireable !== null ? <a href={rung('hireable', 'practice')}>Testnet: {funnel.testnetHireable.toLocaleString('en-US')} hireable for free practice.</a> : null}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className={styles.fade} aria-hidden="true" />
    </section>
  )
}
