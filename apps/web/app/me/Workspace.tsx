'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { useAccount, useBalance, useConfig, useReadContracts } from 'wagmi'
import { useConnectModal } from '@rainbow-me/rainbowkit'
import { switchChain, waitForTransactionReceipt, writeContract } from '@wagmi/core'
import { erc20Abi, formatUnits } from 'viem'
import { ArrowUpRight, Check, ChevronDown, Copy, Download, Hammer, Pencil, ShieldCheck, ShoppingBag } from 'lucide-react'
import { AgentAvatar } from '../_components/AgentAvatar'
import { FUNDER_LABEL } from '../../lib/funder-label'
import { Emblem } from '../_components/campaign/Emblem'
import { useOfficialQuest } from '../_components/campaign/useOfficialQuest'
import { friendlyError, NETWORKS, revokeAllowanceCall, type ChainId, type FriendlyError } from '@marque/commerce/client'
import { Button, ButtonLink, ErrorNote, Skeleton, Tabs } from '../_components/ui'
import { useWalletQuest, type WalletHire } from '../_components/shell/useQuest'
import { NoWalletLine } from '../_components/pass/NoWalletLine'
import { MARQUE_PASS_ID } from '../_components/pass/connector'
import { toast } from '../../lib/toast'
import { copyText } from '../../lib/clipboard'
import { explorerTx } from '../../lib/network'
import { savedAgents, watched, saveWatched, hireLimit, setHireLimit, firedAlerts, markFired, SAVED_EVENT, WATCH_EVENT, type SavedAgent, type WatchedPosition } from '../../lib/local-watch'
import { loanHealth } from '../../lib/loan-health'
import { ProfileAvatar } from '../_components/profile/ProfileAvatar'
import { ProfileEditor } from '../_components/profile/ProfileEditor'
import { AgentPortraitControl } from '../_components/profile/AgentPortraitControl'
import { AgentBannerControl } from '../_components/profile/AgentBannerControl'
import { RegistrationEditor } from '../_components/profile/RegistrationEditor'
import { useWalletProfile } from '../../lib/profile-client'
import styles from './workspace.module.css'
import { WorkspacePositions } from './Positions'
import { RecheckList } from './RecheckList'
import { AgentLoop } from '../builders/AgentLoop'
import { AgentWorkspace } from '../builders/AgentWorkspace'
import { WorkspaceBench } from './Bench'
import { CharterToday, MyCharters, useChartersOn } from './MyCharters'
import { JourneyRail, NextStep, WorkshopStrip, WorkshopTools } from './Workshop'
import { journeyOf, type JourneyAgent } from '../../lib/builder-journey'
import { workspaceNavigation, todayLanes, type TodayLane, type WorkspaceNeed } from '../../lib/workspace-nav'

/**
 * My Marque (SPEC-WORKSPACE 1, DESIGN-V4 3): where a buyer or a builder comes back to. Any address
 * renders read-only; the connected owner gets the write actions (rate, revoke, reclaim), each signed
 * by their own wallet. Networks are shown side by side, never summed (invariant 32).
 */
const ADDR = /^0x[0-9a-fA-F]{40}$/
type View = 'hiring' | 'building'
type Need = WorkspaceNeed
type LogEntry = { at: string | null; chainId: number; kind: string; title: string; jobId: string | null; agent: string | null; amount: string | null; tx: string; key: string }

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const net = (c: number) => (c === 56 ? 'Mainnet' : 'Testnet')
const until = (iso: string | null) => {
  if (!iso) return null
  const ms = Date.parse(iso) - Date.now()
  if (ms <= 0) return 'now'
  const h = Math.floor(ms / 3_600_000)
  return h >= 48 ? `in ${Math.floor(h / 24)} days` : h >= 1 ? `in ${h} h` : `in ${Math.max(1, Math.floor(ms / 60_000))} min`
}
/** "just now", "4 min ago", "2 h ago": when something was read, as a person says it (the exact time stays in the title). */
const sinceWords = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  return s < 45 ? 'just now' : s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86_400 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}
const urgency = (iso: string | null) => { if (!iso) return 'calm'; const h = (Date.parse(iso) - Date.now()) / 3_600_000; return h < 24 ? 'urgent' : h < 72 ? 'soon' : 'calm' }

export function Workspace({ addrParam }: { addrParam: string | null }) {
  const { address: connected, connector } = useAccount()
  const { openConnectModal } = useConnectModal()
  const pathname = usePathname(); const params = useSearchParams()
  // The server never knows the wallet: the first client render matches it (no connected address), then the wallet
  // fills in, so a Pass that reconnects instantly does not break hydration (React #418).
  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])
  const address = addrParam ?? (mounted ? connected : undefined) ?? null
  const own = Boolean(address && connected && address.toLowerCase() === connected.toLowerCase())
  const [view, setView] = useState<View>('hiring')
  useEffect(() => { try { const v = localStorage.getItem('marque:me-view'); if (v === 'building' || v === 'hiring') setView(v) } catch { /* default */ } }, [])
  const pickView = (v: View) => { setView(v); const p = new URLSearchParams(params.toString()); p.set('view', v === 'building' ? 'agents' : 'today'); p.delete('tab'); window.history.replaceState(null, '', `${pathname}?${p.toString()}`); try { localStorage.setItem('marque:me-view', v) } catch { /* fine */ } }
  // A link to a tab of the other view (the wallet menu's "Spending controls" is ?view=money) switches the view too.
  const asked = params.get('view')
  const nav = workspaceNavigation(asked, params.get('tab'), view)
  useEffect(() => {
    if (nav.view !== view) setView(nav.view)
  }, [nav.view, view])
  const tab = nav.tab
  const chartersOn = useChartersOn().data === true
  // The Workshop's "Test it now" opens the Test bench on that agent.
  const [benchPick, setBenchPick] = useState<string | null>(null)
  const { profile } = useWalletProfile(address)
  const [editing, setEditing] = useState(false)
  // The wallet menu's "Edit profile" lands here with ?edit=profile.
  const editAsked = params.get('edit') === 'profile'
  useEffect(() => { if (editAsked && own) setEditing(true) }, [editAsked, own])
  const closeEditor = () => {
    setEditing(false)
    if (editAsked) { const p = new URLSearchParams(params.toString()); p.delete('edit'); window.history.replaceState(null, '', p.size ? `${pathname}?${p.toString()}` : pathname) }
  }
  // In place (29 Oct): router.replace re-rendered the whole page on the server behind the loading screen, so the page
    // flashed and jumped to the top. Next keeps useSearchParams in sync with the history API.
  const setTab = (t: string) => { openedOn.current = null; const p = new URLSearchParams(params.toString()); p.set('view', t); p.delete('tab'); window.history.replaceState(null, '', `${pathname}?${p.toString()}`) }
  // A link to a section (the wallet menu's Spending controls is ?view=money) opens at that section, not at the top.
  // Only the section named when the page opened: a tab click also sets ?view= and must never move the page.
  const openedOn = useRef(params.get('tab') ?? params.get('view'))
  const arrived = useRef(false)
  // The page is still short while its sections load, so one scroll lands nowhere: keep landing on the section as the
  // page grows, for a few seconds, and stop as soon as the reader scrolls themselves.
  useEffect(() => {
    if (arrived.current || !openedOn.current || !address) return
    arrived.current = true
    let moved = false
    const stop = () => { moved = true }
    const go = () => { if (!moved) document.getElementById('me-sections')?.scrollIntoView({ block: 'start' }) }
    addEventListener('wheel', stop, { passive: true }); addEventListener('touchmove', stop, { passive: true }); addEventListener('keydown', stop)
    const timers = [0, 350, 900, 1800, 3000].map((ms) => setTimeout(go, ms))
    const done = setTimeout(() => { removeEventListener('wheel', stop); removeEventListener('touchmove', stop); removeEventListener('keydown', stop) }, 3200)
    return () => { timers.forEach(clearTimeout); clearTimeout(done); removeEventListener('wheel', stop); removeEventListener('touchmove', stop); removeEventListener('keydown', stop) }
  }, [address])

  if (!address) return <Landing onConnect={openConnectModal} />
  const isPass = own && connector?.id === MARQUE_PASS_ID

  function openBench(agentKey?: string) {
    if (agentKey) setBenchPick(agentKey)
    setTab('bench')
    requestAnimationFrame(() => document.getElementById('me-sections')?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }
  const openFromStrip = (agentKey: string, t: 'agents' | 'bench') => {
    if (t === 'bench') { openBench(agentKey); return }
    setTab('agents')
    requestAnimationFrame(() => document.getElementById(`agent-${agentKey}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }
  const hiringTabs = [
    { id: 'today', label: 'Today', content: <div className={styles.todayContent}><CharterToday address={address} /><Dockets address={address} own={own} view="hiring" /><RecheckList address={address} compact /></div> },
    { id: 'positions', label: 'Positions', content: <><WorkspacePositions address={address} /><Watching /></> },
    // Charters (AGENTS.md section 14): the tab exists only once the guards API answers this browser.
    ...(chartersOn ? [{ id: 'charters', label: 'Charters', content: <MyCharters address={address} /> }] : []),
    { id: 'jobs', label: 'Jobs', content: <Jobs address={address} historyInitially={nav.history} /> },
    { id: 'money', label: 'Money', content: <Money address={address} own={own} /> },
  ]
  const buildingTabs = [
    { id: 'agents', label: 'Your agents', content: <>{nav.history ? <details open><summary>Wallet event history</summary><Logbook address={address} building /></details> : null}<Agents address={address} own={own} onTest={openBench} /></> },
    { id: 'bench', label: 'Test bench', content: <WorkspaceBench address={address} pick={benchPick} /> },
    { id: 'demand', label: 'Buyers', content: <AgentWorkspace key={address} initialWallet={address} embedded reportOnly /> },
  ]
  const tabs = view === 'building' ? buildingTabs : hiringTabs
  return (
    <div className={styles.wrap} data-room={view}>
      <header className={styles.hero}>
        <span className={styles.roomMark} aria-hidden="true">{view === 'building' ? <Hammer /> : <ShoppingBag />}</span>
        <div className={styles.heroId}>
          <span className={styles.portrait}>
            <ProfileAvatar address={address} profile={profile} size={64} label={profile?.displayName ? `${profile.displayName}'s portrait` : 'Portrait'} />
            {own ? <button type="button" className={styles.portraitEdit} onClick={() => setEditing(true)} aria-label="Edit your profile" title="Edit your profile"><Pencil aria-hidden="true" /></button> : null}
          </span>
          <div className={styles.heroText}>
            <span className={styles.kicker}>
              <span className={styles.roomName} data-room-name={view}>{view === 'building' ? <Hammer aria-hidden="true" /> : <ShoppingBag aria-hidden="true" />}{view === 'building' ? 'Workshop' : 'Hiring desk'}</span>
              My Marque{own ? '' : ', viewing an address'}
            </span>
            {profile?.displayName ? <h1 className={styles.displayName}>{profile.displayName}</h1> : <h1 className={styles.srOnly}>My Marque, {short(address)}</h1>}
            <div className={styles.identity}>
              <span className={styles.addrText} data-sub={profile?.displayName ? '' : undefined} title={address}>{short(address)}</span>
              <button type="button" className={styles.iconBtn} onClick={async () => { if (await copyText(address)) toast({ tone: 'success', title: 'Address copied' }) }} aria-label="Copy address" title="Copy address"><Copy aria-hidden="true" /></button>
              <a className={styles.iconBtn} href={`https://bscscan.com/address/${address}`} target="_blank" rel="noreferrer" aria-label="View on BscScan" title="View on BscScan"><ArrowUpRight aria-hidden="true" /></a>
              {isPass ? <span className={styles.tag}>Marque Pass</span> : null}
              {own ? null : <a className={styles.link} href="/me">Back to my wallet</a>}
            </div>
            {profile?.bio ? <p className={styles.bio}>{profile.bio}</p> : null}
            {own && profile && !profile.saved ? <button type="button" className={styles.makeIt} onClick={() => setEditing(true)}>Make it yours: a portrait, a name, your preferences</button> : null}
          </div>
        </div>
        {own && profile ? <ProfileEditor address={address} profile={profile} open={editing} onClose={closeEditor} /> : null}
        <div className={styles.toggle} role="radiogroup" aria-label="Which side of Marque">
          {(['hiring', 'building'] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={view === v} data-on={view === v || undefined} data-side={v} onClick={() => pickView(v)}>
              {v === 'hiring' ? <ShoppingBag aria-hidden="true" /> : <Hammer aria-hidden="true" />}
              <span><b>{v === 'hiring' ? 'Hiring' : 'Building'}</b><small>{v === 'hiring' ? 'Jobs you pay agents for' : 'Agents you run for others'}</small></span>
            </button>
          ))}
        </div>
      </header>
      {view === 'building' ? <WorkshopStrip key={address} address={address} onOpen={openFromStrip} /> : <Summary address={address} view={view} />}
      <div className={styles.body} key={view} data-room-body="">
        <div className={styles.main}>
          <div id="me-sections" style={{ scrollMarginTop: 'calc(var(--header-h) + 16px)' }}><Tabs label="My Marque sections" tabs={tabs} value={tabs.some((t) => t.id === tab) ? tab : tabs[0]!.id} onChange={setTab} /></div>
        </div>
        <aside className={styles.aside} aria-label={view === 'building' ? 'Workshop tools and wallet' : 'Wallet'}>
          {view === 'building' ? <WorkshopTools onTest={() => openBench()} /> : null}
          <Balances address={address} own={own} />
          {view === 'hiring' ? (
            <a className={styles.asideLink} href="?view=money" onClick={(e) => { e.preventDefault(); setTab('money') }}>
              <ShieldCheck aria-hidden="true" /><span><b>Spending controls</b><small>Allowances to the escrow, and your own reminder line</small></span>
            </a>
          ) : null}
        </aside>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- summary */

const sumOf = (hs: WalletHire[], states: string[], digits = 2) => {
  const by = new Map<string, number>()
  let unknown = false
  for (const h of hs) if (states.includes(h.state) && h.amount) {
    if (!h.token?.symbol || h.token.decimals === null) { unknown = true; continue }
    by.set(h.token.symbol, (by.get(h.token.symbol) ?? 0) + Number(formatUnits(BigInt(h.amount), h.token.decimals)))
  }
  return [...[...by].map(([sym, v]) => `${v.toLocaleString('en-US', { maximumFractionDigits: digits })} ${sym}`), ...(unknown ? ['Other token units unavailable'] : [])].join(' · ') || '0'
}

function Summary({ address, view }: { address: string; view: View }) {
  const main = useWalletQuest(address, 56), practice = useWalletQuest(address, 97)
  const official = useOfficialQuest(address)
  const [owner, setOwner] = useState<{ agents: number; received: number | null; paid: number | null; partial: boolean } | null>(null)
  const [ownerUnavailable, setOwnerUnavailable] = useState(false)
  useEffect(() => {
    if (view !== 'building') return
    let live = true
    setOwner(null); setOwnerUnavailable(false)
    fetch(`/api/v1/phase2/owner/${address}`).then((r) => (r.ok ? r.json() : null)).then((j: { agents?: OwnerAgent[]; page?: { total: number; nextCursor: string | null } } | null) => {
      if (!live) return
      if (!j) { setOwnerUnavailable(true); return }
      const a = j?.agents ?? []
      setOwner({ agents: j.page?.total ?? a.length, received: a.every(x=>x.seller!==undefined) ? a.reduce((s,x)=>s+x.seller!.jobs.received,0) : null, paid: a.every(x=>x.seller!==undefined) ? a.reduce((s,x)=>s+x.seller!.jobs.paid,0) : null, partial: Boolean(j.page?.nextCursor) })
    }).catch(() => { if (live) setOwnerUnavailable(true) })
    return () => { live = false }
  }, [address, view])
  const hm = main.data?.hires ?? [], hp = practice.data?.hires ?? []
  const all = [...hm, ...hp]
  const pending = main.isPending || practice.isPending
  const running = all.filter((h) => ['OPEN', 'FUNDED', 'SUBMITTED'].includes(h.state)).length
  const hired = Math.min(official?.hire.distinctAgents ?? 0, 3)
  const built = official?.build.agents[0]?.observed ?? 0
  const agents = [...new Map(all.flatMap((h) => h.agent.agentKey ? [[h.agent.agentKey, { ...h.agent, agentKey: h.agent.agentKey }] as const] : [])).values()].slice(0, 5)
  const v = (x: string | number) => (pending ? <Skeleton w={56} h={22} /> : x)
  return (
    <section className={styles.summary} aria-label="At a glance">
      {view === 'hiring' ? (
        <>
          <div className={styles.stat} data-tone="gold">
            <span>Jobs</span><b>{v(all.length)}</b>
            <small>{pending ? '' : `${running} running · ${hm.length} on mainnet, ${hp.length} practice`}</small>
            {agents.length ? <span className={styles.faces} role="img" aria-label={`Hired ${agents.map((a) => a.name).join(', ')}`}>{agents.map((a) => <AgentAvatar key={a.agentKey} id={a.agentKey} reference={a.firstParty} size={24} />)}</span> : null}
          </div>
          <div className={styles.stat} data-tone="azure"><span>In escrow now</span><b>{v(sumOf(hm, ['FUNDED', 'SUBMITTED', 'DISPUTED']))}</b><small>{pending ? '' : `practice ${sumOf(hp, ['FUNDED', 'SUBMITTED', 'DISPUTED'])}`}</small></div>
          <div className={styles.stat} data-tone="jade"><span>Paid to agents</span><b>{v(sumOf(hm, ['COMPLETED', 'PAID']))}</b><small>{pending ? '' : `refunded ${sumOf(hm, ['REFUNDED'])}`}</small></div>
        </>
      ) : (
        <>
          <div className={styles.stat} data-tone="gold"><span>Your agents</span><b>{owner ? owner.agents : ownerUnavailable ? 'Unavailable' : <Skeleton w={40} h={22} />}</b><small>registered or proved identities</small></div>
          <div className={styles.stat} data-tone="azure"><span>Jobs received</span><b>{owner ? owner.received ?? 'Unavailable' : ownerUnavailable ? 'Unavailable' : <Skeleton w={40} h={22} />}</b><small>{owner?.partial ? '30 days, first 8 loaded agents' : 'Marque hires, last 30 days, including unfunded'}</small></div>
          <div className={styles.stat} data-tone="jade"><span>Payments released</span><b>{owner ? owner.paid ?? 'Unavailable' : ownerUnavailable ? 'Unavailable' : <Skeleton w={40} h={22} />}</b><small>{owner?.partial ? '30 days, first 8 loaded agents' : 'Marque jobs created in the last 30 days'}</small></div>
        </>
      )}
      <a className={styles.stat} data-tone="aurora" href={`/quest/${address}`}>
        <span>Set and Earn</span>
        <span className={styles.questLine}><Emblem hire={hired} build={built} size={40} team={official?.excluded.team ?? false} /><b>{official ? `${hired}/3` : '·'}</b><em>hired · build {built}/6</em></span>
        <small>{official?.excluded.team ? 'Team wallet, not counted' : 'Your progress, from chain events'}</small>
      </a>
    </section>
  )
}

function Landing({ onConnect }: { onConnect?: () => void }) {
  const [v, setV] = useState('')
  return (
    <div className={styles.landing}>
      <span className="t-label">My Marque</span>
      <h1>Your jobs, your money and your agents, in one place.</h1>
      <p>Everything here is read from BNB Chain. Look at any wallet, or connect yours to rate, reclaim and revoke.</p>
      <form className={styles.lookup} onSubmit={(e) => { e.preventDefault(); if (ADDR.test(v.trim())) window.location.href = `/me?addr=${v.trim()}` }}>
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder="Look at any wallet's Marque activity: 0x…" spellCheck={false} aria-label="Wallet address" />
        <Button type="submit" disabled={!ADDR.test(v.trim())}>Look</Button>
      </form>
      <div className={styles.landingActions}>
        <Button variant="primary" onClick={onConnect}>Connect a wallet</Button>
        <NoWalletLine />
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- balances */

function Balances({ address, own }: { address: string; own: boolean }) {
  const a = address as `0x${string}`
  const bnb56 = useBalance({ address: a, chainId: 56 }), bnb97 = useBalance({ address: a, chainId: 97 })
  const reads = useReadContracts({ contracts: ([56, 97] as const).flatMap((c) => NETWORKS[c].assets.map((t) => ({ address: t.address, abi: erc20Abi, functionName: 'balanceOf' as const, args: [a] as const, chainId: c }))), query: { refetchInterval: 60_000 } })
  let i = 0
  const rows = ([56, 97] as const).map((c) => ({
    c, native: c === 56 ? bnb56.data : bnb97.data,
    tokens: NETWORKS[c].assets.map((t) => ({ t, v: reads.data?.[i++]?.result as bigint | undefined })),
  }))
  const fmt = (v: bigint | undefined, d: number) => (v === undefined ? null : Number(formatUnits(v, d)).toLocaleString('en-US', { maximumFractionDigits: 4 }))
  return (
    <div className={styles.wallet}>
      {rows.map((r) => {
        const held = r.tokens.filter(({ v }) => v !== undefined && v > 0n)
        const zero = r.tokens.filter(({ v }) => v === 0n).map(({ t }) => t.symbol)
        return (
          <section key={r.c} className={styles.walletNet} data-net={r.c}>
            <h3><i aria-hidden="true" />{r.c === 56 ? 'BSC mainnet' : 'Practice · BSC testnet'}</h3>
            <dl>
              <div><dt>{r.c === 97 ? 'tBNB' : 'BNB'}</dt><dd>{r.native ? fmt(r.native.value, 18) : <Skeleton w={40} h={12} />}</dd></div>
              {held.map(({ t, v }) => <div key={t.address}><dt>{r.c === 97 ? 'test ' : ''}{t.symbol}</dt><dd>{fmt(v, t.decimals)}</dd></div>)}
            </dl>
            {zero.length ? <p className={styles.zero}>{zero.join(', ')}: none</p> : null}
            {own ? (r.c === 56
              ? <a className={styles.link} href="https://pancakeswap.finance/swap?chain=bsc&outputCurrency=0xcE24439F2D9C6a2289F741120FE202248B666666" target="_blank" rel="noreferrer">Get U<ArrowUpRight aria-hidden="true" /></a>
              : <a className={styles.link} href="https://t.me/bnbchain_official_bot" target="_blank" rel="noreferrer">Get test tokens<ArrowUpRight aria-hidden="true" /></a>) : null}
          </section>
        )
      })}
    </div>
  )
}

/* ---------------------------------------------------------------- needs you */

function Dockets({ address, own, view }: { address: string; own: boolean; view: View }) {
  const [items, setItems] = useState<Need[] | null>(null)
  const [team, setTeam] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const config = useConfig()
  const { chainId: walletChain } = useAccount()
  const load = useCallback(() => {
    request.current?.abort()
    const controller = new AbortController(); request.current = controller
    setItems(null); setUnavailable(false); setCheckedAt(null)
    fetch(`/api/v1/wallet/${address}/needs-you`, { signal: controller.signal }).then((r) => (r.ok ? r.json() : null)).then((j: { items: Need[]; team: boolean; observedAt: string; partial?: boolean } | null) => {
      if (controller.signal.aborted) return
      if (!j || !Array.isArray(j.items)) { setUnavailable(true); return }
      setItems(j.items); setTeam(Boolean(j.team)); setCheckedAt(Number.isFinite(Date.parse(j.observedAt)) ? j.observedAt : null); setUnavailable(j.partial === true)
    }).catch(() => { if (!controller.signal.aborted) setUnavailable(true) })
  }, [address])
  useEffect(() => { load(); return () => request.current?.abort() }, [load])
  const local = useWatchAlerts()
  const list = [...(view === 'hiring' ? local.alerts : []), ...(items ?? []).filter((x) => x.side === view)]
  const revoke = async (n: Need) => {
    const chainId = n.chainId as ChainId
    const asset = NETWORKS[chainId].assets.find((a) => a.address.toLowerCase() === n.action.token?.toLowerCase())
    if (!asset) return
    setBusy(n.title)
    try {
      const c = revokeAllowanceCall(chainId, { address: asset.address, symbol: asset.symbol })
      if (walletChain !== chainId) await switchChain(config, { chainId })
      const hash = await writeContract(config, { address: c.to, abi: c.abi, functionName: c.functionName, args: c.args as unknown[], chainId })
      await waitForTransactionReceipt(config, { hash, chainId })
      toast({ tone: 'success', title: `${asset.symbol} allowance set to zero`, href: explorerTx(chainId, hash) })
      load()
    } catch (err) { toast({ tone: 'error', title: friendlyError(err).title }) } finally { setBusy(null) }
  }
  const lanes = todayLanes(list)
  const total = lanes.reduce((n, l) => n + l.rows.length, 0)
  return (
    <section className={styles.needs} aria-labelledby="needs-title">
      <h2 id="needs-title" className={styles.h2}>Today{items ? <span className={styles.count}>{total}</span> : null}</h2>
      {checkedAt && total > 0 ? <p className={styles.fine} title={`${new Date(checkedAt).toISOString().replace('T', ' ').slice(0, 19)} UTC`}>Things that need you, checked {sinceWords(checkedAt)}.</p> : null}
      {team ? <p className={styles.fine}>A published Marque team wallet: its activity is shown, never counted for Set and Earn.</p> : null}
      {unavailable ? <p className={styles.fine} role="status">Some of today&apos;s wallet checks could not be read. No all-clear is assumed. <button type="button" className={styles.textBtn} onClick={load}>Try again</button></p> : items === null ? <div className={styles.skel}><Skeleton h={56} /></div> : null}
      {total === 0 && (unavailable || items === null) ? null
        : total === 0 && local.pending ? <p className={styles.fine}>Reading the watched positions before showing an all-clear.</p>
        : total === 0 && local.unavailable ? <p className={styles.fine}>No wallet action is waiting, but some watched positions could not be read. Open Positions to inspect them.</p>
        : total === 0 ? <p className={styles.calm}><Check aria-hidden="true" />Nothing needs you.{checkedAt ? ` Checked ${new Date(checkedAt).toISOString().slice(11, 16)} UTC.` : ''}</p>
          : (
            <div className={styles.docketBoard}>
              {lanes.map((l) => <Lane key={l.id} lane={l} own={own} busy={busy} onRevoke={revoke} />)}
            </div>
          )}
    </section>
  )
}

// Lanes keep a long list readable: what has a clock first, then leftovers, ratings and allowances. Ratings are one
// row per agent (the rating is per agent, not per job), each lane shows its first rows and opens the rest in place.
type LaneData = TodayLane
const LANE_ROWS = 3
const CLOCK: Record<string, [string, string]> = {
  review: ['Closes', 'Closed'], reclaim: ['Reclaimable', 'Reclaimable'], unfinished: ['Expires', 'Expired'], deliver: ['Due', 'Overdue since'], criterion: ['Closes', 'Closed'],
}
function clock(n: Need) {
  if (!n.deadline) return null
  const [ahead, past] = CLOCK[n.kind] ?? ['Due', 'Since']
  const left = until(n.deadline)
  const day = new Date(n.deadline).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return left === 'now' ? `${past} ${day}` : `${ahead} ${left}`
}

function Lane({ lane, own, busy, onRevoke }: { lane: LaneData; own: boolean; busy: string | null; onRevoke: (n: Need) => void }) {
  const [all, setAll] = useState(false)
  const rows = all ? lane.rows : lane.rows.slice(0, LANE_ROWS)
  const more = lane.rows.length - LANE_ROWS
  return (
    <section className={styles.lane} data-lane={lane.id} aria-label={lane.label}>
      <h3 className={styles.laneHead}>{lane.label}<span>{lane.rows.length}</span></h3>
      <ul className={styles.dockets}>
        {rows.map((n, i) => {
          const due = clock(n)
          return (
            <li key={`${n.kind}-${n.chainId}-${n.jobId}-${i}`} className={styles.docket} data-urgency={n.kind === 'unfinished' && due?.startsWith('Expired') ? 'calm' : urgency(n.deadline)}>
              <span className={styles.docketMark} aria-hidden="true" />
              <div className={styles.docketText}>
                <h4>{n.title}</h4>
                <p>{n.jobs > 1 ? `${n.jobs} delivered jobs. One rating covers the agent and goes on its public record from your wallet.` : n.sentence}</p>
              </div>
              <span className={styles.docketMeta}>
                {n.amount ? <span title="Indexed funded amount">{n.amount}</span> : null}
                <span className={styles.docketNet} data-net={n.chainId ?? undefined}>{n.chainId ? net(n.chainId) : 'This device'}</span>
                {due ? <time className={styles.deadline} dateTime={n.deadline!} title={new Date(n.deadline!).toUTCString()}>{due}</time> : null}
              </span>
              <span className={styles.docketAct}>
                {n.action.do === 'revoke' ? (own ? <Button size="sm" variant="danger" loading={busy === n.title} onClick={() => onRevoke(n)}>{n.action.label}</Button> : null)
                  : n.action.href ? <ButtonLink size="sm" href={n.action.href}>{n.action.label}</ButtonLink> : null}
              </span>
            </li>
          )
        })}
      </ul>
      {more > 0 ? <button type="button" className={styles.laneMore} aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show ${more} more`}</button> : null}
    </section>
  )
}

/* ---------------------------------------------------------------- logbook */

const FILTERS: Array<{ id: string; label: string; kinds: string[] | null }> = [
  { id: 'all', label: 'All', kinds: null }, { id: 'payments', label: 'Payments', kinds: ['payment', 'settlement'] },
  { id: 'deliveries', label: 'Deliveries', kinds: ['delivery'] }, { id: 'ratings', label: 'Ratings', kinds: ['rating'] },
]
const dayOf = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'Time not indexed')

function Logbook({ address, building = false }: { address: string; building?: boolean }) {
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('all')
  const load = useCallback(async (cursor: string | null) => {
    setLoading(true)
    const r = await fetch(`/api/v1/wallet/${address}/logbook${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`).then((x) => (x.ok ? x.json() : null)).catch(() => null) as { entries: LogEntry[]; next: string | null } | null
    setEntries((e) => (cursor ? [...e, ...(r?.entries ?? [])] : r?.entries ?? [])); setNext(r?.next ?? null); setLoading(false)
  }, [address])
  useEffect(() => { void load(null) }, [load])
  const [all, setAll] = useState(false)
  const kinds = FILTERS.find((f) => f.id === filter)?.kinds
  const matching = entries.filter((e) => !kinds || kinds.includes(e.kind))
  // The latest dozen first; the rest one tap away, so the page stays readable on a phone.
  const shown = all ? matching : matching.slice(0, 12)
  const days = useMemo(() => { const m = new Map<string, LogEntry[]>(); for (const e of shown) { const d = dayOf(e.at); m.set(d, [...(m.get(d) ?? []), e]) } return [...m] }, [shown])
  return (
    <div className={styles.logbook}>
      <div className={styles.logTools}>
        <div className={styles.chips} role="radiogroup" aria-label="Filter">{FILTERS.map((f) => <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} data-on={filter === f.id || undefined} onClick={() => setFilter(f.id)}>{f.label}</button>)}</div>
        <a className={styles.link} href={`/api/v1/wallet/${address}/logbook?format=csv`} download><Download aria-hidden="true" />Export CSV</a>
      </div>
      {building ? <p className={styles.fine}>Your hires and their events. Jobs where your agents are paid are listed in Agents.</p> : null}
      {loading && !entries.length ? <div className={styles.skel}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={40} />)}</div>
        : !shown.length ? <p className={styles.empty}>Nothing here yet. Every hire, delivery and rating this wallet makes on Marque is written here, with its transaction.</p>
          : days.map(([day, list]) => (
            <section key={day} className={styles.day}>
              <h3 className={styles.dayHead}>{day}</h3>
              <ol className={styles.log}>
                {list.map((e) => (
                  <li key={e.key} data-kind={e.kind}>
                    <time className={styles.time}>{e.at ? e.at.slice(11, 16) : '··:··'}</time>
                    <span className={styles.event}><b>{e.title}</b>{e.amount ? <span className={styles.amount}>{e.amount}</span> : null}{e.jobId ? <a href={`/jobs/${e.chainId}/${e.jobId}`}>job {e.jobId}</a> : null}</span>
                    <span className={styles.logNet} data-net={e.chainId}>{net(e.chainId)}</span>
                    <a className={styles.tx} href={explorerTx(e.chainId, e.tx)} target="_blank" rel="noreferrer" aria-label="Transaction on BscScan"><ArrowUpRight aria-hidden="true" /></a>
                  </li>
                ))}
              </ol>
            </section>
          ))}
      {!all && matching.length > 12 ? <Button size="sm" onClick={() => setAll(true)}>Show all {matching.length}{next ? '+' : ''}</Button>
        : next ? <Button size="sm" loading={loading} onClick={() => load(next)}>Show older</Button> : null}
    </div>
  )
}

/* ---------------------------------------------------------------- jobs */

const PLAIN: Record<string, (h: WalletHire) => string> = {
  OPEN: () => 'Opened, not paid', FUNDED: () => 'Paid, waiting for delivery', SUBMITTED: () => 'Delivered, review window open',
  DISPUTED: () => 'Problem reported, being decided', COMPLETED: (h) => `Settled to ${h.agent.name ?? 'the provider'}`, PAID: (h) => `Settled, released to ${h.agent.name ?? 'the provider'}`,
  REFUNDED: () => 'Refunded', CANCELLED: () => 'Cancelled', REJECTED: () => 'Rejected', EXPIRED: () => 'Deadline passed',
}
const JOB_FILTERS: Array<{ id: string; label: string; states: string[] | null }> = [
  { id: 'all', label: 'All', states: null }, { id: 'running', label: 'Running', states: ['OPEN', 'FUNDED'] }, { id: 'review', label: 'In review', states: ['SUBMITTED'] },
  { id: 'done', label: 'Completed', states: ['COMPLETED', 'PAID'] }, { id: 'refunds', label: 'Refunds', states: ['REFUNDED', 'EXPIRED', 'CANCELLED'] }, { id: 'disputed', label: 'Disputed', states: ['DISPUTED', 'REJECTED'] },
]
const amt = (h: WalletHire) => (h.amount ? h.token?.symbol && h.token.decimals !== null ? `${Number(formatUnits(BigInt(h.amount), h.token.decimals)).toLocaleString('en-US', { maximumFractionDigits: 4 })} ${h.chainId === 97 ? 'test ' : ''}${h.token.symbol}` : `${h.amount} raw token units` : 'unpaid')

function Jobs({ address, historyInitially = false }: { address: string; historyInitially?: boolean }) {
  const main = useWalletQuest(address, 56), practice = useWalletQuest(address, 97)
  const [f, setF] = useState('all')
  const [find, setFind] = useState('')
  const [history, setHistory] = useState(historyInitially)
  useEffect(() => { setHistory(historyInitially) }, [historyInitially])
  const states = JOB_FILTERS.find((x) => x.id === f)?.states
  const groups = ([[56, main], [97, practice]] as const).map(([c, q]) => ({ c, pending: q.isPending, hires: [...(q.data?.hires ?? [])].reverse().filter((h) => !states || states.includes(h.state)) }))
  return (
    <div className={styles.jobsTab}>
      <div><button type="button" className={styles.textBtn} aria-expanded={history} onClick={() => setHistory(v => !v)}>History</button></div>
      {history ? <Logbook address={address} /> : null}
      <RecheckList address={address} />
      <div className={styles.logTools}>
        <div className={styles.chips} role="radiogroup" aria-label="Job state">{JOB_FILTERS.map((x) => <button key={x.id} type="button" role="radio" aria-checked={f === x.id} data-on={f === x.id || undefined} onClick={() => setF(x.id)}>{x.label}</button>)}</div>
        <form className={styles.find} onSubmit={(e) => { e.preventDefault(); const m = find.trim().match(/^(\d{3,9})$/); if (m) window.location.href = `/jobs/${Number(m[1]) < 10_000 ? 97 : 56}/${m[1]}` }}>
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a job by number" inputMode="numeric" aria-label="Job number" />
        </form>
      </div>
      {groups.map((g) => (
        <section key={g.c} className={styles.jobGroup}>
          <h3 className={styles.dayHead}>{g.c === 56 ? 'BSC mainnet' : 'BSC testnet · test tokens, no real value'}</h3>
          {g.pending ? <Skeleton h={48} /> : !g.hires.length ? <p className={styles.fine}>No jobs here.</p> : (
            <ul className={styles.jobList}>
              {g.hires.map((h) => (
                <li key={h.jobKey}>
                  <a href={`/jobs/${h.chainId}/${h.jobId}`} className={styles.jobRow}>
                    <span className={styles.jobAgent}><b>{h.agent.name ?? 'Identity not linked'}</b><span>job {h.jobId}</span>{!h.agent.agentKey ? <span>The job is on chain; its agent identity is not established.</span> : null}</span>
                    <span className={styles.jobState} data-state={h.state}>{(PLAIN[h.state] ?? (() => h.state))(h)}{h.reasons.includes('team_wallet') ? <span className={styles.funderTag}>{FUNDER_LABEL.team}</span> : h.reasons.includes('self_hire') ? <span className={styles.funderTag}>{FUNDER_LABEL.operator}</span> : null}</span>
                    <span className={styles.amount}>{amt(h)}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}

/* ---------------------------------------------------------------- money */

function Money({ address, own }: { address: string; own: boolean }) {
  const main = useWalletQuest(address, 56), practice = useWalletQuest(address, 97)
  const [limit, setLimit] = useState<string>('')
  useEffect(() => { const l = hireLimit(); setLimit(l === null ? '' : String(l)) }, [])
  const sum = (hires: WalletHire[], states: string[]) => sumOf(hires, states, 4)
  return (
    <div className={styles.money}>
      <div className={styles.moneyCols}>
        {([[56, main], [97, practice]] as const).map(([c, q]) => {
          const hs = q.data?.hires ?? []
          return (
            <section key={c} className={styles.moneyCol}>
              <h3 className={styles.dayHead}>{c === 56 ? 'Mainnet' : 'Testnet (test tokens)'}</h3>
              <dl>
                <div><dt>In escrow now</dt><dd>{q.isPending ? '…' : sum(hs, ['FUNDED', 'SUBMITTED', 'DISPUTED'])}</dd></div>
                <div><dt>Released to agents</dt><dd>{q.isPending ? '…' : sum(hs, ['COMPLETED', 'PAID'])}</dd></div>
                <div><dt>Refunded</dt><dd>{q.isPending ? '…' : sum(hs, ['REFUNDED'])}</dd></div>
              </dl>
              <Allowances address={address} chainId={c} own={own} />
            </section>
          )
        })}
      </div>
      <p className={styles.fine}>Every hire approves exactly its price. Marque never asks for a standing allowance.</p>
      {own ? (
        <div className={styles.limit}>
          <label htmlFor="hire-limit">Ask me twice before any single hire above</label>
          <span className={styles.limitInput}><input id="hire-limit" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} onBlur={() => { const v = Number(limit); setHireLimit(limit.trim() && v > 0 ? v : null); toast({ tone: 'success', title: limit.trim() && v > 0 ? `Reminder set at ${v} U` : 'Reminder removed' }) }} placeholder="5" /><span>U</span></span>
          <span className={styles.fine}>A reminder on this device, not a lock on chain.</span>
        </div>
      ) : null}
    </div>
  )
}

function Allowances({ address, chainId, own }: { address: string; chainId: ChainId; own: boolean }) {
  const config = useConfig()
  const { chainId: walletChain } = useAccount()
  const assets = NETWORKS[chainId].assets
  const commerce = NETWORKS[chainId].commerce
  const reads = useReadContracts({ contracts: assets.map((a) => ({ address: a.address, abi: erc20Abi, functionName: 'allowance' as const, args: [address as `0x${string}`, commerce] as const, chainId })), query: { refetchInterval: 30_000 } })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<FriendlyError | null>(null)
  const revoke = async (a: (typeof assets)[number]) => {
    setBusy(a.symbol); setError(null)
    try {
      const c = revokeAllowanceCall(chainId, { address: a.address, symbol: a.symbol })
      if (walletChain !== chainId) await switchChain(config, { chainId })
      const hash = await writeContract(config, { address: c.to, abi: c.abi, functionName: c.functionName, args: c.args as unknown[], chainId })
      await waitForTransactionReceipt(config, { hash, chainId })
      toast({ tone: 'success', title: `${a.symbol} allowance set to zero`, body: 'The escrow can no longer take this token until you approve again.', href: explorerTx(chainId, hash) })
      await reads.refetch()
    } catch (err) { setError(friendlyError(err)) } finally { setBusy(null) }
  }
  return (
    <div className={styles.allow}>
      <span className={styles.allowHead}>Approved to BNB Chain&apos;s escrow ({short(commerce)})</span>
      {assets.map((a, i) => {
        const v = reads.data?.[i]?.result as bigint | undefined
        return (
          <div key={a.address} className={styles.allowRow}>
            <span>{chainId === 97 ? 'test ' : ''}{a.symbol}</span>
            <span className={styles.amount}>{v === undefined ? (reads.isError ? 'could not read' : '…') : v === 0n ? '0' : Number(formatUnits(v, a.decimals)).toLocaleString('en-US', { maximumFractionDigits: 6 })}</span>
            <span>{own && v !== undefined && v > 0n ? <Button size="sm" variant="danger" loading={busy === a.symbol} disabled={busy !== null} onClick={() => revoke(a)}>Revoke</Button> : v === 0n ? <span className={styles.fine}>nothing to revoke</span> : null}</span>
          </div>
        )
      })}
      {error ? <ErrorNote error={error} /> : null}
    </div>
  )
}

/* ---------------------------------------------------------------- agents (building) */

interface OwnerAgent { firstParty?: boolean; agentKey: string; chainId: number; agentId: string; name: string; imageUrl?: string | null; portraitByOwner?: boolean; category: string | null; listedOnMarque: boolean; quality: { checks: Array<{ id: string; pass: boolean; fix: string | null }> }; jobsReceived: number; jobsPaid: number; jobEvidence?: { funded: number | null; paymentReleased: number | null }; seller?: {jobs:{received:number;funded:number;paid:number}; recentJobs?: Array<{chainId:number;jobId:string;state:string;createdAt:string|null}>; services?: Array<{ kind: string; declaredNow: boolean; quote?: { state: string; nextStep?: string | null } }>}; listingEvidence?: {ownerListed:boolean} }
interface QuestBuild { build: { agents: Array<{ chainId: number; tokenId: string; observed: number; checks: Record<string, { state: string; reason: string; next?: { label: string; href: string } | null }> }> } }
const CRIT: Array<[string, string]> = [['registered', 'Registered'], ['card', 'Agent card'], ['probes', 'Answers'], ['hires', '3 hirers'], ['actions', 'Actions'], ['category', 'In category']]

export function Agents({ address, own = false, onTest }: { address: string; own?: boolean; onTest?: (agentKey: string) => void }) {
  const [owner, setOwner] = useState<OwnerAgent[] | null>(null)
  const [ownerError, setOwnerError] = useState(false)
  const [ownerTotal, setOwnerTotal] = useState<number | null>(null)
  // A portrait set here shows at once, ahead of the owner read's next refresh.
  const [portraits, setPortraits] = useState<Record<string, string | null>>({})
  // A name changed here on chain shows at once.
  const [names, setNames] = useState<Record<string, string>>({})
  const [quest, setQuest] = useState<QuestBuild | null>(null)
  useEffect(() => {
    let live = true
    setOwner(null); setQuest(null); setOwnerError(false); setOwnerTotal(null)
    fetch(`/api/v1/phase2/owner/${address}`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (live) { if (!j) { setOwnerError(true); return }; setOwner(j.agents ?? []); setOwnerTotal(j.page?.total ?? null) } }).catch(() => { if (live) setOwnerError(true) })
    fetch(`/api/v1/quest/${address}`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (live) setQuest(j) }).catch(() => undefined)
    return () => { live = false }
  }, [address])
  if (ownerError) return <p className={styles.empty}>Agent records could not be read. <a href={`/builders/my-agents?wallet=${address}#your-agents`}>Open the agent workspace to retry</a>.</p>
  if (owner === null) return <div className={styles.skel}>{[0, 1].map((i) => <Skeleton key={i} h={88} />)}</div>
  if (!owner.length) return <p className={styles.empty}>No agents indexed for this wallet yet. <a href="/builders">Build one or look up an existing identity</a>.</p>
  return (
    <>
    {ownerTotal !== null && ownerTotal > owner.length ? <p className={styles.fine}>Showing {owner.length} of {ownerTotal} identities. <a href={`/builders/my-agents?wallet=${address}#your-agents`}>See every agent in the workspace</a>.</p> : null}
    <ul className={styles.agents}>
      {owner.map((a) => {
        const q = quest?.build.agents.find((x) => x.chainId === a.chainId && x.tokenId === a.agentId)
        return (
          <li key={a.agentKey} id={`agent-${a.agentKey}`} className={styles.agent}>
            <div className={styles.agentTop}>
              <AgentAvatar id={a.agentKey} reference={false} imageUrl={a.agentKey in portraits ? portraits[a.agentKey] ?? null : a.imageUrl ?? null} size={40} />
              <a href={`/agents/${a.chainId}/${a.agentId}`}><b>{names[a.agentKey] ?? a.name}</b></a>
              <span className={styles.fine}>#{a.agentId} · {net(a.chainId)}</span>
              <span className={styles.pill} data-tone={a.listingEvidence?.ownerListed ? 'good' : undefined}>{a.listingEvidence?.ownerListed ? 'Listed by you' : 'Not listed yet'}</span>
            </div>
            {(() => {
              const steps = journeyOf(a as unknown as JourneyAgent, address)
              const next = steps.find((x) => x.state === 'next')
              return <>
                <JourneyRail steps={steps} />
                {next ? <NextStep step={next} onTest={() => onTest?.(a.agentKey)} /> : <p className={styles.fine}>Every step is done. Keep it answering and its record grows with each job.</p>}
              </>
            })()}
            <p className={styles.agentLine}>
              {a.seller ? (a.seller.jobs.received === 0
                ? 'No jobs in the last 30 days.'
                : `Last 30 days: ${a.seller.jobs.received} job${a.seller.jobs.received === 1 ? '' : 's'} received, ${a.seller.jobs.funded} funded, ${a.seller.jobs.paid} paid out.`)
                : 'Job counts could not be read just now.'}
            </p>
            <div className={styles.agentActions}>
              <a className="btn" href={`/builders/my-agents?wallet=${address}&agent=${a.chainId}:${a.agentId}#your-agents`}>Manage <ArrowUpRight aria-hidden="true" /></a>
              <a className="btn" href={`/builders/check/${a.chainId}/${a.agentId}`}>Full check report <ArrowUpRight aria-hidden="true" /></a>
              <a className="btn" href={`/agents/${a.chainId}/${a.agentId}`}>Its public page <ArrowUpRight aria-hidden="true" /></a>
            </div>
            {q ? (
              <details className={styles.agentDisclosure}>
                <summary><span>Set and Earn checklist <small>{q.observed} of 6 done</small></span><ChevronDown aria-hidden="true" /></summary>
                <div className={styles.crit} aria-label={`Set and Earn: ${q.observed} of 6 criteria observed`}>
                  {CRIT.map(([k, label]) => { const c = k === 'registered' ? (q.checks['registered']?.state === 'observed' && q.checks['listed']?.state === 'observed' ? 'observed' : q.checks['listed']?.state ?? 'not_yet') : q.checks[k]?.state ?? 'not_yet'; return <span key={k} className={styles.critChip} data-state={c} title={q.checks[k]?.reason ?? ''}>{label}</span> })}
                </div>
                <a className={styles.agentMinorLink} href={`/builders/progress/${a.chainId}/${a.agentId}`}>Open the build checklist <ArrowUpRight aria-hidden="true" /></a>
              </details>
            ) : null}
            <AgentLoop agentId={a.agentKey} />
            <details className={styles.agentDisclosure}>
              <summary><span>Agent job history</span><ChevronDown aria-hidden="true" /></summary>
              {a.seller?.recentJobs ? a.seller.recentJobs.length ? <ul className={styles.agentHistory}>{a.seller.recentJobs.map(j => <li key={`${j.chainId}:${j.jobId}`}><a href={`/jobs/${j.chainId}/${j.jobId}`}>Job {j.jobId} · {net(j.chainId)}</a><span>{j.state.replaceAll('_', ' ').toLowerCase()}{j.createdAt ? ` · ${j.createdAt.slice(0, 10)}` : ''}</span></li>)}</ul> : <p className={styles.fine}>No recent jobs in this view.</p> : <p className={styles.fine}>This agent&apos;s recorded jobs could not be read.</p>}
              <a className={styles.agentMinorLink} href={`/builders/my-agents?wallet=${address}&agent=${a.chainId}:${a.agentId}#your-agents`}>Full job and answer workspace <ArrowUpRight aria-hidden="true" /></a>
            </details>
            <div className={styles.agentSettings} role="group" aria-label="Agent profile settings">
            {own && !a.firstParty ? <AgentBannerControl owner={address} agentId={a.agentKey} /> : null}
            {own ? (
              <AgentPortraitControl owner={address} agentId={a.agentKey} hasPortrait={a.agentKey in portraits ? portraits[a.agentKey] !== null : Boolean(a.portraitByOwner)}
                onChanged={(url) => setPortraits((p) => ({ ...p, [a.agentKey]: url }))} />
            ) : null}
            {own ? (
              <RegistrationEditor chainId={a.chainId === 97 ? 97 : 56} tokenId={a.agentId}
                portraitUrl={(() => { const u = a.agentKey in portraits ? portraits[a.agentKey] : a.portraitByOwner ? a.imageUrl : null; return u ? (u.startsWith('/') ? `https://marque.trade${u}` : u) : null })()}
                onSaved={(n) => setNames((m) => ({ ...m, [a.agentKey]: n }))} />
            ) : null}
            </div>
          </li>
        )
      })}
    </ul>
    </>
  )
}

/* ---------------------------------------------------------------- watching */

function useWatchAlerts() {
  const [alerts, setAlerts] = useState<Need[]>([])
  const [pending, setPending] = useState(true), [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    let live = true
    let request: AbortController | null = null
    const run = async () => {
      request?.abort(); const controller = new AbortController(); request = controller
      setPending(true); setUnavailable(false)
      const list = watched()
      const out: Need[] = []
      setAlerts([])
      let failed = false
      for (const w of list) {
        const j = await fetch(`/api/v1/positions/${w.address}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]) }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { venus?: { ok?: boolean; healthFactor?: number | null; liquidation?: { health?: number | null; agrees?: boolean } | null } } | null
        if (controller.signal.aborted) return
        if (!j?.venus?.ok) failed = true
        // Venus's liquidation line when confirmed (MCS-HF-2), else the borrow-limit ratio.
        const hf = loanHealth(j?.venus).health
        if (j?.venus?.ok && w.hfBelow !== null && typeof hf === 'number' && Number.isFinite(hf) && hf < w.hfBelow) {
          out.push({ kind: 'watch', title: `${short(w.address)} health factor ${hf.toFixed(2)}`, sentence: `Below your ${w.hfBelow} line. Ask every health factor agent for a repay plan.`, deadline: null, chainId: 56, jobId: null, action: { label: 'Get a repay plan', href: `/tender?category=health_factor&account=${w.address}` }, side: 'hiring' })
          const key = `${w.address}:hf:${new Date().toISOString().slice(0, 13)}`
          if (!firedAlerts().includes(key)) { markFired(key); try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Marque', { body: `${short(w.address)} health factor ${hf.toFixed(2)}, below ${w.hfBelow}` }) } catch { /* no notifications */ } }
        }
        if (live && !controller.signal.aborted) setAlerts([...out])
      }
      if (live && !controller.signal.aborted) { setAlerts(out); setPending(false); setUnavailable(failed) }
    }
    void run()
    window.addEventListener(WATCH_EVENT, run)
    window.addEventListener('storage', run)
    const t = setInterval(() => { if (document.visibilityState === 'visible') void run() }, 5 * 60_000)
    return () => { live = false; request?.abort(); clearInterval(t); window.removeEventListener(WATCH_EVENT, run); window.removeEventListener('storage', run) }
  }, [])
  return { alerts, pending, unavailable }
}

function Watching() {
  const [saved, setSaved] = useState<SavedAgent[]>([])
  const [list, setList] = useState<WatchedPosition[]>([])
  const [addr, setAddr] = useState('')
  const [hf, setHf] = useState('1.30')
  useEffect(() => {
    const sync = () => setSaved(savedAgents())
    sync(); setList(watched())
    window.addEventListener(SAVED_EVENT, sync)
    return () => window.removeEventListener(SAVED_EVENT, sync)
  }, [])
  const add = () => {
    if (!ADDR.test(addr.trim())) return
    const next = [{ address: addr.trim(), hfBelow: Number(hf) > 1 ? Number(hf) : null, lpNearPct: 5, idle: false, addedAt: new Date().toISOString() }, ...list.filter((x) => x.address.toLowerCase() !== addr.trim().toLowerCase())]
    saveWatched(next); setList(next); setAddr('')
  }
  return (
    <div className={styles.watching}>
      <section>
        <h3 className={styles.dayHead}>Saved agents</h3>
        {saved.length ? (
          <ul className={styles.savedList}>{saved.map((a) => <li key={a.agentId}><a href={a.tokenId ? `/agents/${a.chainId}/${a.tokenId}` : `?hire=${encodeURIComponent(a.agentId)}`}><b>{a.name}</b></a><span className={styles.fine}>{net(a.chainId)}</span><a className={styles.link} href={`?hire=${encodeURIComponent(a.agentId)}`}>Hire</a></li>)}</ul>
        ) : <p className={styles.fine}>Tap the star on any agent to keep it here.</p>}
      </section>
      <section>
        <h3 className={styles.dayHead}>Watched positions</h3>
        <form className={styles.watchForm} onSubmit={(e) => { e.preventDefault(); add() }}>
          <input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Any wallet 0x…" spellCheck={false} aria-label="Wallet to watch" />
          <label>Alert below HF <input value={hf} onChange={(e) => setHf(e.target.value)} inputMode="decimal" aria-label="Health factor alert line" /></label>
          <Button type="submit" size="sm" disabled={!ADDR.test(addr.trim())}>Watch</Button>
        </form>
        {list.length ? <ul className={styles.savedList}>{list.map((w) => <li key={w.address}><span className={styles.mono}>{short(w.address)}</span><span className={styles.fine}>HF below {w.hfBelow ?? 'off'}</span><a className={styles.link} href={`/positions?addr=${w.address}`}>Positions</a><button type="button" className={styles.textBtn} onClick={() => { const n = list.filter((x) => x.address !== w.address); saveWatched(n); setList(n) }}>Stop</button></li>)}</ul> : null}
        <p className={styles.fine}>Saved on this device. Marque re-reads watched positions every 5 minutes while a Marque tab is open.</p>
      </section>
    </div>
  )
}
