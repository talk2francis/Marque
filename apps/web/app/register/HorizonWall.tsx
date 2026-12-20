'use client'
import { useEffect, useRef, type ReactNode } from 'react'
import { useAgentTerms } from '../_components/terms/useTerms'
import type { MarketRow } from './market-model'

/**
 * The Horizon wall's small client island (UI pack 3.5). The tiles are server-rendered children; this only:
 * - holds the row under the pointer (eased to a stop in 650 ms) and slows the others to 0.3 (1.3 s), never on touch;
 * - makes the wall one tab stop with arrow keys between tiles, and turns the wall to a keyboard-focused tile;
 * - pauses the swing and the twinkles when the band is off screen or the tab is hidden.
 * Reduced motion (or the profile's Calm setting) leaves the wall still and wires only the keys.
 */

type Rated = { anim: Animation; raf: number }

function rateTo(store: Map<Element, Rated>, row: Element, target: number, ms: number) {
  const anim = row.getAnimations()[0]
  if (!anim) return
  const prev = store.get(row)
  if (prev?.raf) cancelAnimationFrame(prev.raf)
  const from = anim.playbackRate, t0 = performance.now()
  const entry: Rated = { anim, raf: 0 }
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3)
    anim.updatePlaybackRate(from + (target - from) * e)
    entry.raf = k < 1 ? requestAnimationFrame(step) : 0
  }
  entry.raf = requestAnimationFrame(step)
  store.set(row, entry)
}

const KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

export function HorizonWall({ className, label, children }: { className?: string; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const stage = ref.current
    if (!stage) return
    const band = stage.closest('section') ?? stage
    const axis = stage.querySelector<HTMLElement>('[data-axis]')
    const rows = Array.from(stage.querySelectorAll('ul'))
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset['motion'] === 'calm'
    const rated = new Map<Element, Rated>()
    const timers: Array<ReturnType<typeof setTimeout>> = []
    const off: Array<() => void> = []
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, f: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(type, f as EventListener)
      off.push(() => el.removeEventListener(type, f as EventListener))
    }

    // One tab stop; arrows move between tiles and rows.
    on(stage, 'keydown', (e) => {
      const k = KEYS[e.key]
      const cur = k && (e.target as Element).closest?.('a[data-c]')
      if (!k || !cur) return
      const all = Array.from(stage.querySelectorAll<HTMLAnchorElement>('a[data-c]'))
      const c = Number(cur.getAttribute('data-c')), r = Number(cur.getAttribute('data-r'))
      // Rows differ in length: compare positions from each row's centre.
      const centre = (el: Element) => {
        const n = el.closest('ul')?.children.length ?? 1
        return Number(el.getAttribute('data-c')) - (n - 1) / 2
      }
      const cc = centre(cur)
      let best: HTMLAnchorElement | null = null, bd = Infinity
      for (const t of all) {
        if (t === cur) continue
        const dr = Number(t.getAttribute('data-r')) - r
        const dc = k[0] ? Number(t.getAttribute('data-c')) - c : centre(t) - cc
        let d: number
        if (k[0]) { if (dr !== 0 || Math.sign(dc) !== k[0]) continue; d = Math.abs(dc) }
        else { if (Math.sign(dr) !== k[1]) continue; d = Math.abs(dr) * 100 + Math.abs(dc) }
        if (d < bd) { bd = d; best = t }
      }
      if (best) {
        e.preventDefault()
        all.forEach((t) => { t.tabIndex = -1 })
        best.tabIndex = 0
        best.focus({ preventScroll: true })
      }
    })

    if (!calm) {
      const setAll = (hot: Element | null) => rows.forEach((r) => rateTo(rated, r, hot === null ? 1 : r === hot ? 0 : 0.3, r === hot ? 650 : 1300))
      on(stage, 'pointerover', (e) => {
        if (e.pointerType === 'touch') return
        const row = (e.target as Element).closest?.('a[data-c]')?.closest('ul')
        if (row) setAll(row)
      })
      on(stage, 'pointerout', (e) => {
        if (e.pointerType === 'touch') return
        const to = e.relatedTarget as Element | null
        if ((to && stage.contains(to) && to.closest('a[data-c]')) || stage.contains(document.activeElement)) return
        setAll(null)
      })
      on(stage, 'focusin', (e) => {
        const t = (e.target as Element).closest?.('a[data-c]') as HTMLElement | null
        if (!t) return
        const row = t.closest('ul')
        if (row) setAll(row)
        if (!axis || !row || !t.matches(':focus-visible')) return
        // Turn the wall to the tile once its row has eased to a stop: its own angle plus the row's current swing.
        timers.push(setTimeout(() => {
          const m = new DOMMatrix(getComputedStyle(row).transform)
          const rowA = (Math.atan2(m.m31, m.m11) * 180) / Math.PI
          const tileA = parseFloat((t.parentElement?.style.getPropertyValue('--a') ?? '0')) || 0
          axis.style.setProperty('--ry', `${(-(rowA + tileA)).toFixed(2)}deg`)
        }, 700))
      })
      on(stage, 'focusout', (e) => {
        if (stage.contains(e.relatedTarget as Node | null)) return
        setAll(null)
        axis?.style.setProperty('--ry', '0deg')
      })

      // Pause when off screen or hidden: rows and twinkles read data-paused on the band.
      let visible = true
      const apply = () => { band.toggleAttribute('data-paused', !visible || document.hidden) }
      const io = new IntersectionObserver((entries) => { visible = entries.some((x) => x.isIntersecting); apply() })
      io.observe(band)
      off.push(() => io.disconnect())
      document.addEventListener('visibilitychange', apply)
      off.push(() => document.removeEventListener('visibilitychange', apply))
    }

    return () => {
      off.forEach((f) => f())
      timers.forEach(clearTimeout)
      rated.forEach((x) => { if (x.raf) cancelAnimationFrame(x.raf) })
    }
  }, [])
  return <div ref={ref} className={className} role="group" aria-label={label}>{children}</div>
}

/** A Hire now tile's price, re-read in the browser with every other price on the page (one shared request). */
export function TilePrice({ id, commerce, initial, className, offClassName }: {
  id: string; commerce: MarketRow['commerce']; initial: string; className?: string; offClassName?: string
}) {
  const { terms, now } = useAgentTerms(id, commerce)
  // Before mount the server's reading stands (server and hydration agree); after it, only a fresh quote shows a price.
  if (now === null) return <span className={className}>{initial}</span>
  if (terms.state === 'fresh' && terms.priceLabel) return <span className={className}>{terms.priceLabel}</span>
  return <span className={offClassName}>No live price</span>
}
