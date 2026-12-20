import type { CSSProperties } from 'react'
import s from '../desk/desk.module.css'

/**
 * The instrument inside an open row (UI pack 4.4): a rule with coloured zones or a band, the value now on a knob, and
 * while the BNB price is moved a dashed brass "At $X" marker. MeasureRule carries one threshold and no second marker,
 * so the loan's four marks and the moved marker are drawn here, in the same 3 px language.
 *
 * Labels are anchored proportionally (left p, shifted by p of their own width) so none escapes the rule. Bottom labels
 * closer than a phone can hold are staggered onto a second line (D9).
 */

export interface GaugeLabel { at: number; text: string }

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const anchored = (p: number): CSSProperties => ({ left: `${p * 100}%`, transform: `translateX(${-p * 100}%)` })

/** Which bottom labels drop to a second line: on phones under 22% apart, everywhere under 12%. */
export function stagger(positions: number[]): Array<'' | 'alt' | 'altAll'> {
  const out: Array<'' | 'alt' | 'altAll'> = []
  let last = -1
  positions.forEach((p, i) => {
    if (i > 0 && p - last < 0.22) { out.push(p - last < 0.12 ? 'altAll' : 'alt'); return }
    out.push('')
    last = p
  })
  return out
}

function Instrument({ label, children, bottom, now, nowColor, ghost }: {
  label: string
  children: React.ReactNode
  bottom: GaugeLabel[]
  now: { at: number; text: string }
  nowColor: string
  ghost: { at: number; text: string } | null
}) {
  const sorted = [...bottom].sort((a, b) => a.at - b.at)
  const alts = stagger(sorted.map((b) => clamp01(b.at)))
  const n = clamp01(now.at)
  return (
    <div className={s.inst} role="img" aria-label={label}>
      <svg viewBox="0 0 100 96" preserveAspectRatio="none" aria-hidden="true">{children}</svg>
      {sorted.map((b, i) => (
        <span key={i} className={`${s.lb} ${alts[i] === 'alt' ? s.lbAlt : alts[i] === 'altAll' ? s.lbAltAll : ''}`} style={anchored(clamp01(b.at))} aria-hidden="true">{b.text}</span>
      ))}
      <span className={s.kl} style={{ left: `${n * 100}%`, background: nowColor }} aria-hidden="true" />
      <span className={s.kn} style={{ left: `${n * 100}%`, background: nowColor }} aria-hidden="true" />
      <span className={`${s.lb} ${s.lbTop}`} style={anchored(n)} aria-hidden="true">{now.text}</span>
      {ghost ? (
        <span className={s.ghost} style={{ left: `${clamp01(ghost.at) * 100}%` }} aria-hidden="true">
          <i />
          <span className={s.ghostT} style={{ transform: `translateX(${-clamp01(ghost.at) * 100}%)` }}>{ghost.text}</span>
        </span>
      ) : null}
    </div>
  )
}

const tick = (x: number, key: string | number) => (
  <line key={key} x1={x} x2={x} y1={38} y2={54} style={{ stroke: 'var(--cross)' }} strokeWidth={1} vectorEffect="non-scaling-stroke" />
)

/** Health 0.9 to 2.1: liquidated under 1.00, the person's line, the 1.50 target and 2.00 marked. */
export const HF_MIN = 0.9
export const HF_MAX = 2.1
export function HealthGauge({ hf, line, target, ghost, borrowLimit = false }: { hf: number; line: number; target: number; ghost: { hf: number; text: string } | null; borrowLimit?: boolean }) {
  const at = (v: number) => (v - HF_MIN) / (HF_MAX - HF_MIN)
  const x = (v: number) => clamp01(at(v)) * 100
  // On the borrow-limit basis 1.00 is the borrow limit, not Venus's liquidation line, and is named so.
  const one = borrowLimit ? 'Borrow limit 1.00' : 'Liquidation 1.00'
  return (
    <Instrument
      label={`Health factor ${hf.toFixed(2)}${borrowLimit ? ', against the borrow limit' : ''}. ${borrowLimit ? 'Borrow limit' : 'Venus can liquidate'} at 1.00, your line ${line.toFixed(2)}, target ${target.toFixed(2)}.`}
      bottom={[{ at: at(1), text: one }, { at: at(line), text: `Your line ${line.toFixed(2)}` }, { at: at(target), text: `Target ${target.toFixed(2)}` }, { at: at(2), text: '2.00' }]}
      now={{ at: at(hf), text: `Now ${hf.toFixed(2)}` }}
      nowColor="var(--ink)"
      ghost={ghost ? { at: at(ghost.hf), text: ghost.text } : null}
    >
      <rect x={0} y={42} width={x(1)} height={8} style={{ fill: 'var(--oxide)', opacity: 0.85 }} />
      <rect x={x(1)} y={42} width={x(line) - x(1)} height={8} style={{ fill: 'var(--amber)', opacity: 0.45 }} />
      <rect x={x(line)} y={42} width={100 - x(line)} height={8} style={{ fill: 'var(--moss)', opacity: 0.3 }} />
      {[1, line, target, 2].map((v) => tick(x(v), v))}
    </Instrument>
  )
}

/** A range: the band, ten even ticks, the price now on a knob (moss in range, amber out of it). */
export function RangeGauge({ low, high, now, lowText, highText, nowText, label, ghost }: {
  low: number; high: number; now: number; lowText: string; highText: string; nowText: string; label: string
  ghost: { value: number; text: string } | null
}) {
  const span = high - low
  let lo = Math.max(0, low - span * 0.75), hi = high + span * 0.75
  lo = Math.max(0, Math.min(lo, now - span * 0.1)); hi = Math.max(hi, now + span * 0.1)
  const at = (v: number) => (v - lo) / (hi - lo)
  const inRange = now > low && now < high
  return (
    <Instrument
      label={label}
      bottom={[{ at: at(low), text: lowText }, { at: at(high), text: highText }]}
      now={{ at: at(now), text: `Now ${nowText}` }}
      nowColor={inRange ? 'var(--moss)' : 'var(--amber)'}
      ghost={ghost ? { at: at(ghost.value), text: ghost.text } : null}
    >
      <rect x={0} y={45.5} width={100} height={1} style={{ fill: 'var(--hair-2)' }} />
      <rect x={at(low) * 100} y={36} width={(at(high) - at(low)) * 100} height={20} style={{ fill: 'var(--brass)', fillOpacity: 0.18 }} />
      {Array.from({ length: 11 }, (_, i) => tick(i * 10, i))}
    </Instrument>
  )
}
