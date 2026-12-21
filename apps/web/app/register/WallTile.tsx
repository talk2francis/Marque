'use client'
import { useEffect, useRef, useState } from 'react'
import { MarqueMark } from '../_components/MarqueMark'
import { TilePrice } from './HorizonWall'
import type { MarketRow } from './market-model'
import { afterFailure, pictureState } from './picture-state'

/**
 * One agent tile on the Horizon wall (21 Dec 2026). The server only puts agents here whose own picture the image proxy
 * has checked and stored, so a picture normally loads. While it loads the tile shows its plain face, never a platform
 * mark. If it fails in the browser anyway, the tile turns into the next reserve agent from the same row (each reserve
 * a different picture, shown nowhere else on the wall); with no reserve left it keeps the agent's name and state on a
 * plain face. It never shows a logo in place of an agent's picture.
 */
export interface WallCandidate {
  id: string
  name: string
  href: string
  ariaLabel: string
  state: 'live' | 'test' | 'prev' | 'off'
  label: string
  reference: boolean
  imageSrc: string
  imageSrcSet?: string
  commerce?: MarketRow['commerce']
}

export function WallTile({ candidates, tabIndex, c, r, classes }: {
  candidates: WallCandidate[]
  /** The wall's one tab stop goes to the first candidate's tile only. */
  tabIndex: number
  c: number
  r: number
  classes: { face: string; avatar: string; picture: string; ref: string; name: string; price: string; state: string; test: string }
}) {
  const [at, setAt] = useState(0)
  const [loaded, setLoaded] = useState<string | null>(null)
  const a = candidates[Math.min(at, candidates.length - 1)]!
  const failedAll = at >= candidates.length
  const picture = useRef<HTMLImageElement | null>(null)
  const fail = (src: string) => setAt((i) => afterFailure(i, candidates.map((x) => x.imageSrc), src))
  // A picture the browser finished or failed before hydration fires no event React can see: read it once here.
  useEffect(() => {
    if (failedAll) return
    const state = pictureState(picture.current)
    if (state === 'loaded') setLoaded(a.imageSrc)
    else if (state === 'failed') fail(a.imageSrc)
  }, [a.imageSrc, failedAll])
  return (
    <a className={classes.face} href={a.href} tabIndex={tabIndex} data-c={c} data-r={r} data-state={a.state} aria-label={a.ariaLabel}>
      <span className={classes.avatar} aria-hidden="true">
        {failedAll ? null : (
          <img
            key={a.imageSrc}
            className={classes.picture}
            src={a.imageSrc}
            srcSet={a.imageSrcSet}
            alt=""
            width={132}
            height={132}
            decoding="async"
            data-loaded={loaded === a.imageSrc || undefined}
            ref={picture}
            onLoad={() => setLoaded(a.imageSrc)}
            onError={() => fail(a.imageSrc)}
          />
        )}
        {a.reference ? <span className={classes.ref} title="Marque reference agent"><MarqueMark size={14} variant="simple" /></span> : null}
      </span>
      <span className={classes.name}>{a.name}</span>
      {a.state === 'live' && a.commerce
        ? <TilePrice id={a.id} commerce={a.commerce} initial={a.label} className={classes.price} offClassName={classes.state} />
        : <span className={a.state === 'test' ? classes.test : classes.state}>{a.label}</span>}
    </a>
  )
}
