'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAccount } from 'wagmi'
import { Field, SelectField } from '../ui/Field'
import { Button, Disclosure } from '../ui'
import { taskSentence, type StructuredTask, type PaidTaskGuide } from '@marque/commerce/client'
import { readBrief } from '../../../lib/brief'

/**
 * The task, as a small form per category (DESIGN-SYSTEM.md 8.5 step 1). Each form
 * composes the plain-English sentence the agent's own parser accepts
 * (packages/agent-engines, plain-tasks.test.ts), so a buyer never pays for a
 * refusal and never types a placeholder. "Write it yourself" is always there.
 */
export interface TaskValue {
  task: string; ready: boolean; missing: string | null
  /** The category fields behind the sentence; the quote route re-validates them (invariant 42). */
  structured?: StructuredTask | null
}

const ADDR = /^0x[0-9a-fA-F]{40}$/
// A real Venus account with a live loan, the MCS-HF-2 subject (docs/standard). Shown as an example only.
export const EXAMPLE_LOAN = '0x60AA3AEE06E2345A17E4d4B12c53E046F4F63CAf'
// Marque's own PancakeSwap V3 position (the proof-run LP, docs/pancakeswap-proof.json).
export const EXAMPLE_POSITION = '7367728'
export const EXAMPLE_POSITION_OWNER = '0x2e010AaDFdFEbC2AdFCAFA5F83e9687ffA47C573'

const num = (v: string) => (v.trim() === '' ? null : Number(v))
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** Live examples for the form (/api/v1/hire/examples): real Venus loans and PancakeSwap V3 positions, read from chain. */
interface LiveExamples { loans: Array<{ address: string; healthFactor: number | null; basis?: string; borrowedUsd: number }>; positions: Array<{ tokenId: string; owner: string; pair: string; inRange: boolean }> }
let examplesOnce: Promise<LiveExamples | null> | null = null
function useLiveExamples(): LiveExamples | null {
  const [x, setX] = useState<LiveExamples | null>(null)
  useEffect(() => {
    examplesOnce ??= fetch('/api/v1/hire/examples').then((r) => (r.ok ? r.json() : null)).catch(() => null)
    let live = true
    void examplesOnce.then((v) => { if (live) setX(v) })
    return () => { live = false }
  }, [])
  return x
}
const usd = (n: number) => (n >= 1000 ? `$${(n / 1000).toFixed(1)}k` : `$${n}`)

/**
 * Examples, quietly (3 Nov): one small link; the list opens only when asked and closes once one is picked, so a form
 * never reads as a wall of suggestions.
 */
function Examples({ label, items, disabled }: { label: string; items: Array<{ key: string; text: string; title?: string; pick: () => void }>; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!items.length) return null
  return (
    <span className="taskform-ex">
      <button type="button" className="taskform-link" aria-expanded={open} disabled={disabled} onClick={() => setOpen((v) => !v)}>{label}</button>
      {open ? (
        <span className="taskform-ex-list" role="list">
          {items.map((x) => <button key={x.key} type="button" role="listitem" className="taskform-ex-item" title={x.title} disabled={disabled} onClick={() => { x.pick(); setOpen(false) }}>{x.text}</button>)}
        </span>
      ) : null}
    </span>
  )
}
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4))))

export function TaskForm({ category, agentName, onChange, disabled, taskExample, taskGuide, allowBrief = true }: {
  category: string | null; agentName: string; onChange: (v: TaskValue) => void; disabled?: boolean
  /** The seller's own example task when it works from a JSON object instead of a sentence. */
  taskExample?: string | null
  taskGuide?: PaidTaskGuide | null
  /** Offer the plain-English brief. Off where every agent must get the same structured task (the tender). */
  allowBrief?: boolean
}) {
  const [note, setNote] = useState('')
  const [inner, setInner] = useState<TaskValue>({ task: '', ready: false, missing: null })
  // A plain-English brief (3 Nov): any category form can switch to the buyer's own words, and back.
  const [own, setOwn] = useState(false)
  const shape = jsonShape(taskExample)
  const typed = !shape && !taskGuide && category !== null && FORM_CATEGORIES.has(category)
  const hasForm = typed && !own
  // Free text is added on top of the structured task, never instead of it (SPEC-SUPPLY 4).
  useEffect(() => {
    const extra = note.trim()
    if (!hasForm || !inner.structured) { onChange(inner); return }
    onChange({ ...inner, task: extra ? `${inner.task} ${extra}` : inner.task, structured: { ...inner.structured, note: extra || null } })
  }, [inner, note, hasForm])
  return (
    <div className="taskform">
      {shape
        ? <Structured shape={shape} category={category} agentName={agentName} onChange={setInner} disabled={disabled} />
        : taskGuide ? <SellerTask guide={taskGuide} agentName={agentName} onChange={setInner} disabled={disabled} />
          : typed && own ? <Free agentName={agentName} onChange={setInner} disabled={disabled} example={BRIEF_EXAMPLE[category!]} />
            : <Inner category={category} agentName={agentName} onChange={setInner} disabled={disabled} />}
      {typed && allowBrief ? (
        <p className="fld-help"><button type="button" className="taskform-link" disabled={disabled} onClick={() => setOwn((v) => !v)}>{own ? 'Use the form instead' : 'Or describe it in your own words'}</button></p>
      ) : null}
      {hasForm ? (
        <div className="fld">
          <label className="fld-label" htmlFor="task-note"><span>Anything else {agentName} should know</span><span className="fld-opt">optional</span></label>
          <textarea id="task-note" className="taskform-text" rows={2} maxLength={TASK_NOTE_MAX} value={note} disabled={disabled} onChange={(e) => setNote(e.target.value)} placeholder="For example: keep it to Venus, or explain each step." />
        </div>
      ) : null}
      <p className="fld-help">The job record notes it came through marque.trade. <a href="/docs/attribution">Why</a></p>
    </div>
  )
}

/** DD 04.3: ask only for what a task needs. The server still accepts up to 1,200 characters (hire/quote). */
export const TASK_TEXT_MAX = 600
export const TASK_NOTE_MAX = 200

const FORM_CATEGORIES = new Set(['health_factor', 'grid', 'rebalancing', 'yield', 'security'])

function SellerTask({ guide, agentName, onChange, disabled }: { guide: PaidTaskGuide; agentName: string; onChange: (v: TaskValue) => void; disabled?: boolean }) {
  const [text, setText] = useState('')
  const v = useMemo<TaskValue>(() => ({ task: text.trim(), ready: text.trim().length >= 12, missing: text.trim().length >= 12 ? null : 'Describe the task, or adapt the agent\'s example.', structured: null }), [text])
  useEmit(onChange, v)
  return <div className="fld">
    <p className="fld-help">This agent offers: <strong>{guide.title}</strong>. Its published task guidance is shown below.</p>
    <label className="fld-label" htmlFor="seller-task">Your task for {agentName}</label>
    <textarea id="seller-task" className="taskform-text" rows={5} maxLength={Math.max(TASK_TEXT_MAX, guide.example.length)} value={text} disabled={disabled} onChange={e => setText(e.target.value)} placeholder={guide.example} />
    <Button size="sm" disabled={disabled} onClick={() => setText(guide.example)}>Use the agent&apos;s example</Button>
    <p className="fld-help">Replace example wallets, tokens or positions with the ones you want checked before asking for a price. Write only what the agent needs: the task is published on BNB Chain.</p>
    {guide.inputs.length ? <Disclosure summary="What this task accepts"><dl>{guide.inputs.map(input => <div key={input.name}><dt>{input.name}</dt><dd>{input.hint}</dd></div>)}</dl></Disclosure> : null}
  </div>
}
const structured = (category: string, fields: Record<string, unknown>): StructuredTask => ({ category, fields })

function Inner({ category, agentName, onChange, disabled }: { category: string | null; agentName: string; onChange: (v: TaskValue) => void; disabled?: boolean }) {
  switch (category) {
    case 'health_factor': return <HealthFactor agentName={agentName} onChange={onChange} disabled={disabled} />
    case 'grid': return <Grid onChange={onChange} disabled={disabled} />
    case 'rebalancing': return <Rebalance onChange={onChange} disabled={disabled} />
    case 'yield': return <Yield onChange={onChange} disabled={disabled} />
    case 'security': return <Security onChange={onChange} disabled={disabled} />
    default: return <Free agentName={agentName} onChange={onChange} disabled={disabled} />
  }
}

function useEmit(onChange: (v: TaskValue) => void, v: TaskValue) {
  useEffect(() => { onChange(v) }, [v.task, v.ready, v.missing])
}

function HealthFactor({ agentName, onChange, disabled }: { agentName: string; onChange: (v: TaskValue) => void; disabled?: boolean }) {
  const { address } = useAccount()
  const [addr, setAddr] = useState('')
  const [target, setTarget] = useState('2.5')
  // A brief from /positions fills the form; the buyer still sees and edits every field.
  useEffect(() => { const b = readBrief('health_factor'); if (b?.category === 'health_factor') { setAddr(b.address); setTarget(String(b.targetHf)) } }, [])
  // The connected wallet fills an empty field; a brief's own account (same mount) is never replaced.
  useEffect(() => { if (!addr && address && !readBrief('health_factor')) setAddr(address) }, [address])
  const examples = useLiveExamples()
  const t = num(target)
  const addrOk = ADDR.test(addr)
  const targetOk = t !== null && t > 1 && t <= 10
  const v = useMemo<TaskValue>(() => ({
    task: taskSentence('health_factor', { address: addr, targetHf: t ?? 2.5 }),
    ready: addrOk && targetOk,
    structured: addrOk && targetOk ? structured('health_factor', { address: addr, targetHf: t }) : null,
    missing: !addrOk ? 'Enter the Venus account to check.' : !targetOk ? 'Pick a target health factor above 1.' : null,
  }), [addr, t, addrOk, targetOk])
  useEmit(onChange, v)
  return (
    <div className="taskform-grid">
      <Field label="Venus account to check" kind="mono" value={addr} onChange={setAddr} placeholder="0x…" disabled={disabled}
        error={addr && !addrOk ? 'A BNB Smart Chain address starts 0x and has 40 more characters.' : null}
        help={<span className="taskform-help">{address && addr.toLowerCase() === address.toLowerCase() ? 'Your connected wallet. ' : ''}{examples?.loans.length
          ? <Examples label="Try a live Venus loan" disabled={disabled} items={examples.loans.map((l) => ({ key: l.address, title: l.address, pick: () => setAddr(l.address), text: `${shortAddr(l.address)} · ${l.basis === 'borrow-limit' ? 'borrow limit' : 'HF'} ${l.healthFactor !== null && l.healthFactor < 100 ? l.healthFactor.toFixed(2) : 'n/a'} · ${usd(l.borrowedUsd)} borrowed` }))} />
          : <>No Venus loan? <button type="button" className="taskform-link" onClick={() => setAddr(EXAMPLE_LOAN)}>Use a real account with a live loan</button></>}</span>} />
      <Field label="Restore it to" value={target} onChange={setTarget} unit="health factor" disabled={disabled}
        error={target && !targetOk ? 'Choose a target between 1 and 10.' : null} help={`${agentName} works out the exact repay to reach this.`} />
    </div>
  )
}

const PAIRS = [{ value: 'BNB', label: 'BNB / USDT' }, { value: 'BTCB', label: 'BTCB / USDT' }, { value: 'ETH', label: 'ETH / USDT' }]

function Grid({ onChange, disabled }: { onChange: (v: TaskValue) => void; disabled?: boolean }) {
  const [pair, setPair] = useState('BNB')
  const [lo, setLo] = useState('')
  const [hi, setHi] = useState('')
  const [cap, setCap] = useState('500')
  const [bandAsked, setBandAsked] = useState<number | null>(null)
  useEffect(() => { const b = readBrief('grid'); if (b?.category === 'grid') { if (PAIRS.some((p) => p.value === b.pair)) setPair(b.pair); setCap(String(Math.round(b.capitalUsd))); if (b.bandPct) setBandAsked(b.bandPct) } }, [])
  const [stop, setStop] = useState('')
  const [levels, setLevels] = useState('10')
  const [spot, setSpot] = useState<{ price: number; block: string } | null>(null)
  useEffect(() => {
    let live = true
    setSpot(null)
    fetch(`/api/v1/spot?symbol=${pair}`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (live && j && typeof j.price === 'number') setSpot({ price: j.price, block: j.blockNumber })
    }).catch(() => undefined)
    return () => { live = false }
  }, [pair])
  const L = num(lo), H = num(hi), C = num(cap), S = num(stop), N = num(levels)
  const bandOk = L !== null && H !== null && L > 0 && H > L
  const capOk = C !== null && C > 0
  const stopOk = S === null || (L !== null && S < L)
  const lvOk = N === null || (Number.isInteger(N) && N >= 2 && N <= 50)
  const v = useMemo<TaskValue>(() => ({
    task: taskSentence('grid', { pair, lower: L ?? lo, upper: H ?? hi, capitalUsd: C ?? cap, ...(S !== null ? { stop: S } : {}), ...(N !== null ? { levels: N } : {}) }),
    ready: bandOk && capOk && stopOk && lvOk,
    structured: bandOk && capOk && stopOk && lvOk ? structured('grid', { pair, lower: L, upper: H, capitalUsd: C, ...(S !== null ? { stop: S } : {}), ...(N !== null ? { levels: N } : {}) }) : null,
    missing: !bandOk ? 'Set a lower and an upper price, lower first.' : !capOk ? 'Set the capital in USDT.' : !stopOk ? 'The stop must sit below the lower price.' : !lvOk ? 'Levels: a whole number from 2 to 50.' : null,
  }), [pair, lo, hi, cap, stop, N, S, bandOk, capOk, stopOk, lvOk])
  useEmit(onChange, v)
  const band = (pct: number) => { if (!spot) return; setLo(fmt(spot.price * (1 - pct))); setHi(fmt(spot.price * (1 + pct))) }
  // The band starts at ±10% around the live price once it is read (or the band a practice brief asks for), and follows
  // the pair until the buyer types a bound of their own (V4.4 P3).
  const autoBand = useRef(true)
  useEffect(() => { if (spot && (autoBand.current || (!lo && !hi))) { band(bandAsked ?? 0.1); setBandAsked(null); autoBand.current = true } }, [bandAsked, spot])
  const own = (set: (v: string) => void) => (v: string) => { autoBand.current = false; set(v) }
  return (
    <div className="taskform-grid">
      <SelectField label="Pair" value={pair} onChange={setPair} options={PAIRS} help={spot ? <span className="taskform-help">{pair} now {fmt(spot.price)} USDT on PancakeSwap, block {Number(spot.block).toLocaleString('en-US')}. <button type="button" className="taskform-link" onClick={() => band(0.1)}>Band ±10%</button> · <button type="button" className="taskform-link" onClick={() => band(0.05)}>±5%</button></span> : 'Reading the current price…'} />
      <Field label="Capital" value={cap} onChange={setCap} unit="USDT" disabled={disabled} error={cap && !capOk ? 'Enter an amount above 0.' : null} />
      <Field label="Lower price" value={lo} onChange={own(setLo)} unit="USDT" disabled={disabled} error={lo && hi && !bandOk ? 'Lower must be below upper.' : null} />
      <Field label="Upper price" value={hi} onChange={own(setHi)} unit="USDT" disabled={disabled} />
      <Field label="Stop (optional)" value={stop} onChange={setStop} unit="USDT" disabled={disabled} error={!stopOk ? 'Below the lower price.' : null} help="No level is placed at or below it." />
      <Field label="Levels" value={levels} onChange={setLevels} disabled={disabled} error={!lvOk ? 'From 2 to 50.' : null} />
    </div>
  )
}

function Rebalance({ onChange, disabled }: { onChange: (v: TaskValue) => void; disabled?: boolean }) {
  const { address } = useAccount()
  const [id, setId] = useState('')
  const [owner, setOwner] = useState('')
  const examples = useLiveExamples()
  const [pct, setPct] = useState('5')
  useEffect(() => { const b = readBrief('rebalancing'); if (b?.category === 'rebalancing') { setId(b.positionId); if (b.address) setOwner(b.address) } }, [])
  useEffect(() => { if (!owner && address && !(readBrief('rebalancing') as { address?: string } | null)?.address) setOwner(address) }, [address])
  const [mine, setMine] = useState<Array<{ tokenId: string; pair: string; inRange: boolean }> | null>(null)
  useEffect(() => {
    if (!address) { setMine(null); return }
    let live = true
    fetch(`/api/v1/pancakeswap/${address}`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!live || !j) return
      const list = (j.positions ?? []) as Array<{ tokenId: string; pair: string; inRange: boolean }>
      setMine(list.map((p) => ({ tokenId: String(p.tokenId), pair: p.pair, inRange: Boolean(p.inRange) })))
      if (list[0]) setId((cur) => cur || String(list[0]!.tokenId))
    }).catch(() => setMine([]))
    return () => { live = false }
  }, [address])
  const P = num(pct)
  const idOk = /^\d{1,12}$/.test(id)
  const ownerOk = ADDR.test(owner)
  const pctOk = P !== null && P > 0 && P <= 50
  const ok = idOk && ownerOk && pctOk
  const v = useMemo<TaskValue>(() => ({
    task: taskSentence('rebalancing', { positionId: id, address: owner, targetRangePct: P ?? 5 }),
    ready: ok,
    missing: !idOk ? 'Enter the position number.' : !ownerOk ? 'Enter the wallet that owns the position.' : !pctOk ? 'Pick a range width between 0 and 50%.' : null,
    structured: ok ? structured('rebalancing', { positionId: id, address: owner, targetRangePct: P }) : null,
  }), [id, owner, P, ok, idOk, ownerOk, pctOk])
  useEmit(onChange, v)
  return (
    <div className="taskform-grid">
      <Field label="PancakeSwap V3 position" value={id} onChange={(x) => setId(x.replace(/[^0-9]/g, ''))} kind="mono" placeholder="Position number" disabled={disabled}
        help={<span className="taskform-help">
          {mine && mine.length ? <>Yours: {mine.map((p, i) => <span key={p.tokenId}>{i ? ', ' : ''}<button type="button" className="taskform-link" onClick={() => setId(p.tokenId)}>#{p.tokenId} {p.pair}{p.inRange ? '' : ' (out of range)'}</button></span>)}. </> : address && mine ? 'No V3 positions in your wallet. ' : ''}
          {examples?.positions.length
            ? <Examples label="Try a live position" disabled={disabled} items={examples.positions.map((p) => ({ key: p.tokenId, pick: () => { setId(p.tokenId); setOwner(p.owner) }, text: `#${p.tokenId} · ${p.pair} · ${p.inRange ? 'in range' : 'out of range'}` }))} />
            : <button type="button" className="taskform-link" onClick={() => { setId(EXAMPLE_POSITION); setOwner(EXAMPLE_POSITION_OWNER) }}>Use Marque&apos;s own live position #{EXAMPLE_POSITION}</button>}
        </span>} />
      <Field label="Owner wallet" kind="mono" value={owner} onChange={setOwner} placeholder="0x…" disabled={disabled}
        error={owner && !ownerOk ? 'A BNB Smart Chain address starts 0x and has 40 more characters.' : null}
        help={address && owner.toLowerCase() === address.toLowerCase() ? 'Your connected wallet.' : 'The wallet that holds the position.'} />
      <Field label="New range" value={pct} onChange={setPct} unit="± % of price" disabled={disabled} error={pct && !pctOk ? 'Between 0 and 50.' : null} help="Requested range for the selected agent. A quote is not permission to move assets." />
    </div>
  )
}

const YIELD_ASSET_OPTIONS = [{ value: 'USDT', label: 'USDT' }, { value: 'USDC', label: 'USDC' }, { value: 'FDUSD', label: 'FDUSD' }, { value: 'U', label: 'U' }]

/** Typical placements: a small, a mid and a treasury-sized amount, each with a holding period. */
const YIELD_PRESETS: Array<[number, string, number]> = [[1000, 'USDT', 30], [25000, 'USDC', 90], [250000, 'USDT', 180], [500, 'U', 7], [10000, 'FDUSD', 60]]

function Yield({ onChange, disabled }: { onChange: (v: TaskValue) => void; disabled?: boolean }) {
  const [asset, setAsset] = useState('USDT')
  const [amount, setAmount] = useState('1000')
  const [days, setDays] = useState('30')
  const [current, setCurrent] = useState('')
  useEffect(() => { const b = readBrief('yield'); if (b?.category === 'yield') { if (YIELD_ASSET_OPTIONS.some((o) => o.value === b.asset)) setAsset(b.asset); setAmount(String(Number(b.amount.toFixed(2)))) } }, [])
  const A = num(amount), D = num(days), R = num(current)
  const amountOk = A !== null && A > 0
  const daysOk = D !== null && Number.isInteger(D) && D > 0 && D <= 3650
  const currentOk = R === null || (R >= 0 && R <= 1000)
  const ok = amountOk && daysOk && currentOk
  const fields = { amount: A ?? 0, asset, holdingDays: D ?? 0, ...(R !== null ? { currentAprPct: R } : {}) }
  const v = useMemo<TaskValue>(() => ({
    task: taskSentence('yield', fields),
    ready: ok,
    missing: !amountOk ? 'Enter the amount to place.' : !daysOk ? 'Say how many days you will hold it.' : !currentOk ? 'Your current yield, as a percentage.' : null,
    structured: ok ? structured('yield', fields) : null,
  }), [asset, A, D, R, ok, amountOk, daysOk, currentOk])
  useEmit(onChange, v)
  return (
    <div className="taskform-grid">
      <SelectField label="Asset" value={asset} onChange={setAsset} options={YIELD_ASSET_OPTIONS} />
      <Field label="Amount" value={amount} onChange={setAmount} unit={asset} disabled={disabled} error={amount && !amountOk ? 'Enter an amount above 0.' : null}
        help={<span className="taskform-help">Routes are ranked net of switching costs at this size. <Examples label="Try a typical size" disabled={disabled} items={YIELD_PRESETS.map(([a, sym, d]) => ({ key: `${a}${sym}`, pick: () => { setAmount(String(a)); setAsset(sym); setDays(String(d)) }, text: `${a.toLocaleString('en-US')} ${sym} for ${d} days` }))} /></span>} />
      <Field label="Holding period" value={days} onChange={setDays} unit="days" disabled={disabled} error={days && !daysOk ? 'Whole days, 1 or more.' : null} />
      <Field label="Earning now (optional)" value={current} onChange={setCurrent} unit="% a year" disabled={disabled} error={!currentOk ? 'A percentage from 0.' : null} help="Leave empty if it sits idle." />
    </div>
  )
}

/** Well-known BNB Smart Chain token contracts, by symbol: a quick way to see what a token check returns. */
const SECURITY_EXAMPLES: Array<[string, string]> = [
  ['CAKE', '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82'], ['USDT', '0x55d398326f99059fF775485246999027B3197955'],
  ['BTCB', '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c'], ['TWT', '0x4B0F1812e5Df2A09796481Ff14017e6005508003'], ['WBNB', '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c'],
]

function Security({ onChange, disabled }: { onChange: (v: TaskValue) => void; disabled?: boolean }) {
  const [token, setToken] = useState('')
  useEffect(() => { const b = readBrief('security'); if (b?.category === 'security') setToken(b.token) }, [])
  const ok = ADDR.test(token)
  const v = useMemo<TaskValue>(() => ({
    task: taskSentence('security', { token }),
    ready: ok,
    missing: ok ? null : 'Enter the token contract address.',
    structured: ok ? structured('security', { token }) : null,
  }), [token, ok])
  useEmit(onChange, v)
  return <Field label="Token contract" kind="mono" value={token} onChange={setToken} placeholder="0x…" disabled={disabled} error={token && !ok ? 'A contract address starts 0x and has 40 more characters.' : null}
    help={<span className="taskform-help"><Examples label="Try a BNB Chain token" disabled={disabled} items={SECURITY_EXAMPLES.map(([sym, a]) => ({ key: a, title: a, pick: () => setToken(a), text: `${sym} · ${shortAddr(a)}` }))} /></span>} />
}

/** One sentence per category, shown as the brief's example: what a buyer would say in their own words. */
const BRIEF_EXAMPLE: Record<string, string> = {
  health_factor: 'Check the Venus loan of 0x60AA3AEE06E2345A17E4d4B12c53E046F4F63CAf and tell me how much to repay to get back to a health factor of 1.5.',
  rebalancing: 'My PancakeSwap V3 position 7367728 (owner 0x2e010AaDFdFEbC2AdFCAFA5F83e9687ffA47C573) drifted out of range. Propose a new range about 5% each side of the price.',
  yield: 'Where should 5,000 USDT earn the most on BNB Chain over the next 60 days, after switching costs?',
  grid: 'Plan a 12-level grid for BNB/USDT about 10% either side of the current price with 1,000 USDT and a stop 15% below.',
  security: 'Is the token at 0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82 safe to buy? Check taxes, owner powers and liquidity.',
}

function Free({ agentName, onChange, disabled, example }: { agentName: string; onChange: (v: TaskValue) => void; disabled?: boolean; example?: string }) {
  const [text, setText] = useState('')
  const v = useMemo<TaskValue>(() => ({ task: text.trim(), ready: text.trim().length >= 12, missing: text.trim().length >= 12 ? null : 'Describe the task in a sentence.' }), [text])
  useEmit(onChange, v)
  return (
    <div className="fld">
      <label className="fld-label" htmlFor="free-task"><span>Describe the job for {agentName}</span></label>
      <textarea id="free-task" className="taskform-text" rows={4} maxLength={TASK_TEXT_MAX} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} placeholder={example ?? `Say what ${agentName} should work on, with the numbers it needs.`} />
      {example ? <p className="fld-help"><button type="button" className="taskform-link" disabled={disabled} onClick={() => setText(example)}>Start from this example</button>. Name the account, position or token you mean; the agent prices exactly what you write.</p> : <p className="fld-help">Write only what the agent needs: the task is published on BNB Chain.</p>}
    </div>
  )
}

/**
 * Sellers that work from numbers, not sentences (chainhelix since 28 Sep): their card's
 * example task is a JSON object. A loan-shaped example (collateral, debt, prices) gets a
 * small loan form; any other shape gets the example itself to edit, checked as JSON.
 */
type Shape = { kind: 'loan' } | { kind: 'json'; example: string }

function jsonShape(example: string | null | undefined): Shape | null {
  if (!example) return null
  try {
    const j = JSON.parse(example) as Record<string, unknown>
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null
    if ('collateral' in j && 'debt' in j && 'prices' in j) return { kind: 'loan' }
    return { kind: 'json', example: JSON.stringify(j, null, 2) }
  } catch {
    return null
  }
}

const LOAN_ASSETS = [{ value: 'BNB', label: 'BNB' }, { value: 'BTCB', label: 'BTCB' }, { value: 'ETH', label: 'ETH' }]

function Structured({ shape, category, agentName, onChange, disabled }: {
  shape: Shape; category: string | null; agentName: string; onChange: (v: TaskValue) => void; disabled?: boolean
}) {
  if (shape.kind === 'loan') return <LoanNumbers agentName={agentName} onChange={onChange} disabled={disabled} />
  return <JsonTask example={shape.example} agentName={agentName} category={category} onChange={onChange} disabled={disabled} />
}

function LoanNumbers({ agentName, onChange, disabled }: { agentName: string; onChange: (v: TaskValue) => void; disabled?: boolean }) {
  const [asset, setAsset] = useState('BNB')
  const [amount, setAmount] = useState('2')
  const [lt, setLt] = useState('0.8')
  const [debt, setDebt] = useState('600')
  const [price, setPrice] = useState('')
  const [spotBlock, setSpotBlock] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setSpotBlock(null)
    fetch(`/api/v1/spot?symbol=${asset}`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (live && j && typeof j.price === 'number') { setPrice(fmt(j.price)); setSpotBlock(String(j.blockNumber ?? '')) }
    }).catch(() => undefined)
    return () => { live = false }
  }, [asset])
  const A = num(amount), T = num(lt), D = num(debt), P = num(price)
  const aOk = A !== null && A > 0
  const tOk = T !== null && T > 0 && T < 1
  const dOk = D !== null && D > 0
  const pOk = P !== null && P > 0
  const v = useMemo<TaskValue>(() => ({
    task: JSON.stringify({ collateral: { [asset]: { amount: A, liqThreshold: T } }, debt: { USDT: D }, prices: { [asset]: P, USDT: 1 } }),
    ready: aOk && tOk && dOk && pOk,
    missing: !aOk ? 'Enter the collateral amount.' : !tOk ? 'The liquidation threshold is a fraction between 0 and 1.' : !dOk ? 'Enter the USDT debt.' : !pOk ? 'Enter the collateral price.' : null,
  }), [asset, A, T, D, P, aOk, tOk, dOk, pOk])
  useEmit(onChange, v)
  return (
    <div className="taskform-grid">
      <SelectField label="Collateral" value={asset} onChange={setAsset} options={LOAN_ASSETS} help={`${agentName} works from the numbers you send, not from an address.`} />
      <Field label="Amount" value={amount} onChange={setAmount} unit={asset} disabled={disabled} error={amount && !aOk ? 'Above 0.' : null} />
      <Field label="Liquidation threshold" value={lt} onChange={setLt} disabled={disabled} error={lt && !tOk ? 'Between 0 and 1, e.g. 0.8.' : null} help="Venus shows it per market as the collateral factor." />
      <Field label="Debt" value={debt} onChange={setDebt} unit="USDT" disabled={disabled} error={debt && !dOk ? 'Above 0.' : null} />
      <Field label={`${asset} price`} value={price} onChange={setPrice} unit="USDT" disabled={disabled} error={price && !pOk ? 'Above 0.' : null}
        help={spotBlock ? `PancakeSwap spot at block ${Number(spotBlock).toLocaleString('en-US')}.` : 'Reading the current price…'} />
    </div>
  )
}

function JsonTask({ example, agentName, category, onChange, disabled }: {
  example: string; agentName: string; category: string | null; onChange: (v: TaskValue) => void; disabled?: boolean
}) {
  const [text, setText] = useState(example)
  let ok = false
  try { const j = JSON.parse(text) as unknown; ok = Boolean(j) && typeof j === 'object' && !Array.isArray(j) } catch { ok = false }
  const v = useMemo<TaskValue>(() => ({
    task: ok ? JSON.stringify(JSON.parse(text)) : text,
    ready: ok,
    missing: ok ? null : `${agentName} reads a JSON object; this one does not parse.`,
  }), [text, ok])
  useEmit(onChange, v)
  return (
    <div className="fld" data-category={category ?? undefined}>
      <label className="fld-label" htmlFor="json-task"><span>Task for {agentName}, in the shape its card asks for</span></label>
      <textarea id="json-task" className="taskform-text taskform-mono" rows={6} maxLength={2000} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} spellCheck={false} />
    </div>
  )
}
