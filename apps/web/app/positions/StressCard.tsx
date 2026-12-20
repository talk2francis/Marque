'use client'
import { useId, useMemo, useRef } from 'react'
import s from '../desk/desk.module.css'
import { price, priceShort, usd, usdChange } from './format'
import {
  CHART_H, CHART_W, MOVE_MAX, MOVE_MIN, MOVE_STEP, at, chartGeometry, liquidationPreset, pctOfX, xOfPct, yOf,
  type Scenario, type StressModel,
} from './stress'

/**
 * "If BNB moves" (UI pack 4.3): the read-out, the chart of worth after the loan against the BNB price, the slider,
 * the presets and the note. The chart is decorative for assistive technology; the read-out above it and the slider
 * carry the same facts as text and a native control. Dragging on the chart moves the same value as the slider.
 */

const BAND_COLOURS = ['var(--brass)', 'var(--cat-grid)', 'var(--cat-yield)', 'var(--cat-health)'] as const
const NOTE = 'A scenario, not a forecast: every token that is not a stablecoin moves by the same percentage as BNB; stablecoins stay at $1. Venus can liquidate a loan once health reaches 1.00. Past that point the line shows worth before any liquidation: it does not simulate a liquidation, its penalty or the balances left after one.'
const NOTE_BORROW_LIMIT = ' Venus\'s liquidation line could not be confirmed for this loan, so the chart marks no liquidation and its health is against the borrow limit.'

export function loanWords(sc: Scenario): { text: string; colour: string } | null {
  if (sc.hf === null) return null
  if (sc.loan === 'liquidated') return { text: 'Could be liquidated', colour: 'var(--oxide)' }
  return { text: `Health ${sc.hf.toFixed(2)}`, colour: sc.loan === 'under' ? 'var(--amber)' : 'var(--moss)' }
}

export function StressCard({ model, pct, setPct, line, scenario, now }: {
  model: StressModel
  pct: number
  setPct: (p: number) => void
  line: number
  scenario: Scenario
  now: Scenario
}) {
  const g = useMemo(() => chartGeometry(model, line), [model, line])
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const drag = useRef(false)
  const preset = liquidationPreset(model)
  const presets = useMemo(() => {
    const list: Array<{ t: string; v: number; risk?: boolean }> = [
      { t: '-30%', v: -30 }, { t: '-10%', v: -10 }, { t: 'Now', v: 0 }, { t: '+10%', v: 10 }, { t: '+30%', v: 30 },
    ]
    if (preset !== null) list.push({ t: 'Liquidation', v: preset, risk: true })
    return list.sort((a, b) => a.v - b.v)
  }, [preset])

  const fromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    if (r.width > 0) setPct(pctOfX((e.clientX - r.left) / r.width))
  }
  const f = xOfPct(pct) / CHART_W
  const yv = Math.min(1, Math.max(0, yOf(g, scenario.net) / CHART_H))
  const moved = pct !== 0
  const loan = loanWords(scenario)
  const dNet = scenario.net - now.net
  const liqX = g.liqZone
  const tip = model.tag && scenario.tagUsd !== null ? `${model.tag.symbol} ${price(scenario.tagUsd)}` : null

  return (
    <section className={`${s.card} ${s.stress}`} aria-labelledby={`${uid}-h`}>
      <div className={s.sh}>
        <h2 id={`${uid}-h`}>If BNB moves</h2>
        <p>Drag the price. Every position below is worked out again.</p>
      </div>
      <div className={s.pbRead}>
        <div className={s.pbPrice}>
          <span className={s.k2}>BNB</span>
          <b className={s.num}>{price(scenario.bnbUsd)}</b>
          <span className={`${s.pbChg} ${s.num}`} style={{ color: pct < 0 ? 'var(--oxide)' : pct > 0 ? 'var(--moss)' : 'var(--ink-3)' }}>
            {moved ? `${pct > 0 ? '+' : '-'}${Math.abs(pct).toFixed(1)}%` : 'now'}
          </span>
        </div>
        <div className={`${s.pbSide} ${s.num}`}>
          <div><span className={s.k}>Worth, after the loan</span><b>{usd(scenario.net)}</b></div>
          <div><span className={s.k}>Change</span><b style={{ color: dNet >= 0 ? 'var(--moss)' : 'var(--oxide)' }}>{moved ? usdChange(dNet) : '$0'}</b></div>
          {loan ? <div><span className={s.k}>Venus loan</span><b style={{ color: loan.colour }}>{loan.text}</b></div> : null}
        </div>
      </div>

      <div
        className={s.pbChart}
        onPointerDown={(e) => { drag.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); fromPointer(e) }}
        onPointerMove={(e) => { if (drag.current) fromPointer(e) }}
        onPointerUp={() => { drag.current = false }}
        onPointerCancel={() => { drag.current = false }}
      >
        <svg className={s.pbSvg} viewBox={`0 0 ${CHART_W} ${CHART_H}`} width="100%" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <pattern id={`${uid}h`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="8" style={{ stroke: 'var(--oxide)', strokeOpacity: 0.35 }} strokeWidth="2" />
            </pattern>
            <linearGradient id={`${uid}g`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style={{ stopColor: 'var(--brass)', stopOpacity: 0.22 }} />
              <stop offset="1" style={{ stopColor: 'var(--brass)', stopOpacity: 0 }} />
            </linearGradient>
          </defs>
          {[250, 200, 150, 100, 50].map((y) => (
            <line key={y} x1="0" x2={CHART_W} y1={y} y2={y} style={{ stroke: 'var(--hair)' }} strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          {liqX ? <rect x={liqX.x0} y="0" width={liqX.x1 - liqX.x0} height={CHART_H} style={{ fill: `url(#${uid}h)` }} /> : null}
          {g.bands.map((b, i) => (
            <rect key={i} x={b.x0} y="0" width={b.x1 - b.x0} height={CHART_H} style={{ fill: BAND_COLOURS[i % BAND_COLOURS.length], fillOpacity: 0.08 }} />
          ))}
          {g.area.map((d, i) => <path key={i} d={d} style={{ fill: `url(#${uid}g)` }} />)}
          {g.runs.map((r, i) => (
            <path key={i} d={r.d} style={{ fill: 'none', stroke: r.liquidated ? 'var(--oxide)' : 'var(--ink)' }} strokeWidth={r.liquidated ? 2 : 2.2}
              strokeDasharray={r.liquidated ? '5 5' : undefined} vectorEffect="non-scaling-stroke" />
          ))}
          {liqX ? (
            <line x1={liqX.x0 === 0 ? liqX.x1 : liqX.x0} x2={liqX.x0 === 0 ? liqX.x1 : liqX.x0} y1="0" y2={CHART_H} style={{ stroke: 'var(--oxide)' }} strokeWidth="1" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
          ) : null}
          <line x1={CHART_W / 2} x2={CHART_W / 2} y1="0" y2={CHART_H} style={{ stroke: 'var(--ink-3)' }} strokeWidth="1" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        </svg>
        {liqX && liqX.x1 - liqX.x0 > 40 ? (
          <span className={s.pbZ} style={{ left: `${liqX.x0 / 10}%`, width: `${(liqX.x1 - liqX.x0) / 10}%`, color: 'var(--oxide)' }} aria-hidden="true">Venus could liquidate</span>
        ) : null}
        {g.bands.map((b, i) => (
          <span key={i} className={s.pbZ} style={{ left: `${b.x0 / 10}%`, width: `${(b.x1 - b.x0) / 10}%`, color: BAND_COLOURS[i % BAND_COLOURS.length] }} aria-hidden="true">{b.label}</span>
        ))}
        <span className={s.pbNow} style={{ left: '50%' }} aria-hidden="true">Now</span>
        <div className={s.pbCur} style={{ left: `${(f * 100).toFixed(2)}%` }} aria-hidden="true">
          <span className={s.pbDot} style={{ top: `${(yv * 100).toFixed(2)}%` }} />
          {tip ? <span className={`${s.pbTip} ${f > 0.78 ? s.pbTipFlip : ''}`}>{tip}</span> : null}
        </div>
      </div>
      <div className={`${s.pbAxis} ${s.num}`} aria-hidden="true">
        <span>{priceShort(model.bnbUsd * (1 + MOVE_MIN / 100))}, half</span>
        <span>{price(model.bnbUsd)} now</span>
        <span>{priceShort(model.bnbUsd * (1 + MOVE_MAX / 100))}, half again</span>
      </div>
      <input
        className={s.pbRange} type="range" min={MOVE_MIN} max={MOVE_MAX} step={MOVE_STEP} value={pct}
        onChange={(e) => setPct(parseFloat(e.target.value))}
        aria-label="Move the BNB price, in percent"
        aria-valuetext={`${moved ? `${pct > 0 ? 'Up' : 'Down'} ${Math.abs(pct).toFixed(1)} percent, ` : ''}BNB ${price(scenario.bnbUsd)}, worth after the loan ${usd(scenario.net)}${loan ? `, Venus loan ${loan.text.toLowerCase()}` : ''}`}
      />
      <div className={s.pbPre} role="group" aria-label="Jump to a move">
        {presets.map((b) => (
          <button key={b.t} type="button" aria-pressed={Math.abs(pct - b.v) < 0.01}
            className={`${Math.abs(pct - b.v) < 0.01 ? s.on : ''} ${b.risk ? s.risk : ''}`} onClick={() => setPct(b.v)}>
            {b.t}
          </button>
        ))}
      </div>
      <p className={s.pbNote}>{NOTE}{model.venus && model.venus.basis === 'borrow-limit' ? NOTE_BORROW_LIMIT : ''}</p>
    </section>
  )
}

/** Today's scenario and the moved one, worked out once per change. */
export function useScenarios(model: StressModel | null, pct: number, line: number): { now: Scenario; moved: Scenario } | null {
  return useMemo(() => (model ? { now: at(model, 0, line), moved: at(model, pct, line) } : null), [model, pct, line])
}
