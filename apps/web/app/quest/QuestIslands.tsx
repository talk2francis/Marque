'use client'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowUpRight, Check, Copy, Share2 } from 'lucide-react'
import { campaignClock } from '@marque/commerce/client'
import { declaredFor, rememberQuestAddress, setDeclared } from '../_components/campaign/store'
import { copyText } from '../../lib/clipboard'
import { track } from '../../lib/track'
import styles from './quest.module.css'
import sides from './both-sides.module.css'

const ADDR = /^0x[0-9a-fA-F]{40}$/

/** "I registered this wallet": kept in this browser only, shown as Declared, never green. */
export function DeclaredTick({ address, formUrl }: { address: string; formUrl: string }) {
  const [on, setOn] = useState(false)
  useEffect(() => { setOn(declaredFor(address)) }, [address])
  return (
    <div className={styles.declared}>
      <label className={styles.tick}>
        <input type="checkbox" checked={on} onChange={(e) => { setOn(e.target.checked); setDeclared(address, e.target.checked) }} />
        <span>I registered this wallet</span>
        <span className={styles.declaredState} data-on={on || undefined}>{on ? 'Declared by you' : 'Marque cannot see the form'}</span>
      </label>
      <a className="btn btn--sm" href={formUrl} target="_blank" rel="noreferrer">Open the form<ArrowUpRight aria-hidden="true" /></a>
    </div>
  )
}

export function ShareProgress({ address, agents, markets, build }: { address: string; agents: number; markets: number; build: number }) {
  const [copied, setCopied] = useState(false)
  const [showAddress, setShowAddress] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [days, setDays] = useState<number | null>(null)
  useEffect(() => { setDays(campaignClock(Date.now()).days) }, [])
  // The default link hides the wallet (/quest/s/{token}); the person can choose to show it.
  useEffect(() => {
    let live = true
    fetch(`/api/v1/quest/${address}/share`).then((r) => (r.ok ? r.json() : null)).then((j: { token?: string } | null) => { if (live && j?.token) setToken(j.token) }).catch(() => undefined)
    return () => { live = false }
  }, [address])
  const url = showAddress || !token ? `https://marque.trade/quest/${address}` : `https://marque.trade/quest/s/${token}`
  const ready = showAddress || token !== null
  const left = days === null ? '' : days > 0 ? `, ${days} day${days === 1 ? '' : 's'} left` : ''
  const text = `My BNB Chain Set and Earn progress, read from chain on Marque: ${agents} of 3 hires, ${markets} of 2 marketplaces, ${build} of 6 build criteria${left}. Check yours:`
  const x = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`
  return (
    <div className={styles.share}>
      <label className={styles.shareAddr}><input type="checkbox" checked={showAddress} onChange={(e) => setShowAddress(e.target.checked)} />Show my address</label>
      <button type="button" className="btn btn--sm" disabled={!ready} onClick={async () => { if (await copyText(url)) { setCopied(true); setTimeout(() => setCopied(false), 2000) } }}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? 'Link copied' : 'Copy link'}
      </button>
      <a className="btn btn--sm" href={ready ? x : undefined} aria-disabled={!ready || undefined} target="_blank" rel="noreferrer"><Share2 aria-hidden="true" />Post on X</a>
    </div>
  )
}

/**
 * Paste any address: checked here, remembered in this browser, then opened at /quest/{address}. No signature, nothing
 * is sent. The look is the UI pack's (Both sides): a 52 px field with a search mark and the Check button beside it.
 */
export function QuestChecker({ initial }: { initial?: string }) {
  const router = useRouter()
  const [value, setValue] = useState(initial ?? '')
  const [error, setError] = useState<string | null>(null)
  const go = (addr: string) => {
    const a = addr.trim()
    if (!ADDR.test(a)) { setError('That is not a wallet address. It starts with 0x and has 40 more characters.'); return }
    setError(null)
    rememberQuestAddress(a)
    router.push(`/quest/${a}`)
  }
  return (
    <form className={sides.check} onSubmit={(e) => { e.preventDefault(); go(value) }} role="search" aria-label="Check a wallet">
      <label className={sides.input}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input id="quest-address" value={value} onChange={(e) => setValue(e.target.value)} placeholder="A campaign wallet address" aria-label="Wallet address" spellCheck={false} autoComplete="off" inputMode="text" aria-invalid={error ? true : undefined} aria-describedby={error ? 'quest-address-error' : undefined} />
      </label>
      <button type="submit" className={`${sides.btn} ${sides.pri} ${sides.checkBtn}`}>Check</button>
      {error ? <p id="quest-address-error" className={sides.error} role="alert">{error}</p> : null}
    </form>
  )
}

/** "Share this record": copies the board's own address, /quest/{address}. The share card (Open Graph) is unchanged. */
export function ShareRecord({ address }: { address: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (await copyText(`${window.location.origin}/quest/${address}`)) { setCopied(true); setTimeout(() => setCopied(false), 2000) }
  }
  return (
    <button type="button" className={`${sides.btn} ${sides.share}`} onClick={copy}>
      <span aria-live="polite">{copied ? 'Link copied' : 'Share this record'}</span>
    </button>
  )
}

/** "Show all N": one toggle for the rows past the first eight in both columns. */
const ShowAllContext = createContext(false)
export function ShowAllScope({ total, ids, children }: { total: number | null; ids: string[]; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <ShowAllContext.Provider value={open}>
      {children}
      <button type="button" className={`${sides.btn} ${sides.more}`} aria-expanded={open} aria-controls={ids.join(' ')} onClick={() => setOpen((o) => !o)}>
        {open ? 'Show fewer' : total === null ? 'Show all' : `Show all ${total}`}
      </button>
    </ShowAllContext.Provider>
  )
}
export function ShowAllRest({ id, children }: { id: string; children: ReactNode }) {
  const open = useContext(ShowAllContext)
  return <div id={id} hidden={!open}>{children}</div>
}

/** The next-step button: counts the click (anonymous, the step only) and follows the link. */
export function NextLink({ href, step, children }: { href: string; step: string; children: ReactNode }) {
  return <a className="btn btn--primary" href={href} onClick={() => track('quest_next_click', { step })}>{children}</a>
}

/** One anonymous "progress checked" count per page view of /quest/{address}. The address is never sent. */
export function QuestViewed() {
  useEffect(() => { track('quest_check', undefined, { once: true }) }, [])
  return null
}
