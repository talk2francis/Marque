#!/usr/bin/env node
/**
 * Marque launch alerts (LAUNCH-RUNBOOK section 3, P2-11 item 5). One pass a minute under PM2
 * (`marque-alerts`). Each signal fires one Telegram message when its condition has held for
 * its window, and one recovery message when it clears. State lives in
 * /root/.marque/alerts-state.json so a restart neither re-pages nor forgets.
 *
 *   node ops/marque-alerts.mjs            loop (PM2)
 *   node ops/marque-alerts.mjs --once     one pass, print every signal's reading
 *   node ops/marque-alerts.mjs --test     send one test message per signal, then exit
 *
 * Telegram: MARQUE_TELEGRAM_BOT_TOKEN and MARQUE_TELEGRAM_CHAT_ID in secrets.env. Without
 * them every alert is written to stdout (PM2 log) and nothing is paged. MARQUE_TELEGRAM_THREAD_ID
 * posts into one forum topic of that chat (the community group's health topic), never General.
 */
import { readFileSync, writeFileSync, existsSync, statfsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import postgres from 'postgres'
import { categorySupplyReading, disputeExpiryReading, keeperReadings } from './alert-readings.mjs'

const SECRETS = '/root/.marque/secrets.env'
const env = Object.fromEntries(readFileSync(SECRETS, 'utf8').split('\n').filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const BASE = env.MARQUE_PUBLIC_URL || 'https://marque.trade'
const TOKEN = env.MARQUE_TELEGRAM_BOT_TOKEN || ''
const CHAT = env.MARQUE_TELEGRAM_CHAT_ID || ''
const THREAD = /^\d+$/.test(env.MARQUE_TELEGRAM_THREAD_ID || '') ? Number(env.MARQUE_TELEGRAM_THREAD_ID) : null
// Server housekeeping (disk, memory, restarts, gas floats) is the operator's business, not the community's: those
// signals go to a private chat when MARQUE_TELEGRAM_OPS_CHAT_ID is set, and to the PM2 log only when it is not.
const OPS_CHAT = env.MARQUE_TELEGRAM_OPS_CHAT_ID || ''
const OPS_ONLY = new Set(['disk', 'pm2_restart_loop', 'seller_memory', 'keeper_bnb', 'keeper_heartbeat', 'keeper_settlement_backlog', 'disputes_and_deadlines'])
const STATE = '/root/.marque/alerts-state.json'
const ACCESS_LOG = '/var/log/caddy/marque-access.log'
const KEEPER = '0x8c97dE21658c0831DBA8431153e56d8aD0ee05F8'
const KEEPER_MIN_BNB = 0.0005
const sql = postgres(env.DATABASE_URL, { max: 2, idle_timeout: 20 })

const args = new Set(process.argv.slice(2))
const log = (...a) => console.log(new Date().toISOString(), ...a)

async function telegram(text, ops = false) {
  if (ops) {
    if (!TOKEN || !OPS_CHAT) { log('[ops only]', text.replace(/\n/g, ' | ')); return false }
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: OPS_CHAT, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(10_000) }).catch((e) => ({ ok: false, statusText: e.message }))
    if (!r.ok) log('[telegram ops failed]', r.status ?? '', r.statusText ?? '')
    return r.ok
  }
  if (!TOKEN || !CHAT) { log('[telegram off]', text.replace(/\n/g, ' | ')); return false }
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: CHAT, ...(THREAD ? { message_thread_id: THREAD } : {}), text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10_000),
  }).catch((e) => ({ ok: false, statusText: e.message }))
  if (!r.ok) log('[telegram failed]', r.status ?? '', r.statusText ?? '')
  return r.ok
}

const getJson = async (path) => {
  const r = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(20_000), headers: { 'cache-control': 'no-cache' } })
  if (!r.ok) throw new Error(`${path} ${r.status}`)
  return r.json()
}

// Read the keeper's own completed cycle from PostgreSQL, independently of public pulse.
let keeperSnapshot
function readKeeper() {
  keeperSnapshot ??= (async () => {
    try {
      const [row] = await sql.begin('read only', async (conn) => {
        await conn`set local statement_timeout = '5s'`
        return conn`select at, status from worker_status where worker = 'keeper'`
      })
      return keeperReadings(row)
    } catch {
      return {
        heartbeat: { bad: true, detail: 'could not read the keeper heartbeat from PostgreSQL' },
        settlements: { bad: false, error: true, detail: 'settlement progress unavailable while the keeper read fails' },
      }
    }
  })()
  return keeperSnapshot
}

/**
 * Every signal: `read` returns { bad, detail }; `holdMs` is how long `bad` must hold before
 * paging. Readings that cannot be taken count as bad only for the signals where silence is
 * itself the incident.
 */
const SIGNALS = [
  {
    id: 'indexer_lag', title: 'Quest index lag on BSC mainnet', holdMs: 2 * 60_000,
    read: async () => {
      const p = await getJson('/api/v1/pulse')
      const lag = p.network?.lagBlocks
      return { bad: lag === null || lag > 200, detail: lag === null ? 'indexer lag unknown (no head or cursor)' : `${lag} blocks behind head` }
    },
  },
  {
    id: 'seller_quotes', title: 'Reference seller not quoting', holdMs: 0,
    read: async () => {
      const fp = JSON.parse(readFileSync('/root/marque/config/first-party.json', 'utf8')).agents.filter((a) => a.chainId === 56)
      const rows = await sql`
        select q.agent_id, max(q.created_at) filter (where q.ok) as last_ok, max(q.created_at) as last_any
        from commerce_quote q where q.agent_id = any(${fp.map((a) => `56:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432:${a.tokenId}`)})
        group by q.agent_id`
      const now = Date.now()
      const failing = fp.filter((a) => {
        const r = rows.find((x) => x.agent_id.endsWith(`:${a.tokenId}`))
        return !r || !r.last_ok || now - new Date(r.last_ok).getTime() > 25 * 60_000
      })
      return { bad: failing.length > 0, detail: failing.length ? `no good quote in 25 min: ${failing.map((a) => a.slug).join(', ')}` : `all ${fp.length} quoting` }
    },
  },
  {
    id: 'hireable_per_category', title: 'A quest category has fewer than 3 hireable agents', holdMs: 5 * 60_000,
    read: async () => {
      const c = await getJson('/api/v1/phase2/coverage')
      return categorySupplyReading(c)
    },
  },
  {
    id: 'http_5xx', title: '5xx rate over 1% on marque.trade', holdMs: 5 * 60_000,
    read: async () => {
      if (!existsSync(ACCESS_LOG)) return { bad: false, detail: 'no access log yet' }
      const since = Date.now() / 1000 - 300
      // The last 4 MB is minutes of traffic even under load; reading by bytes keeps the
      // monitor small (reading 20k lines of a load test pushed it past its ceiling).
      const lines = execFileSync('tail', ['-c', '4000000', ACCESS_LOG], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\n')
      let total = 0; let err = 0
      for (const l of lines) {
        if (!l) continue
        try { const j = JSON.parse(l); if (j.ts < since) continue; total++; if (j.status >= 500) err++ } catch { /* partial line */ }
      }
      const rate = total ? err / total : 0
      return { bad: total >= 50 && rate > 0.01, detail: `${err} of ${total} requests in 5 min (${(rate * 100).toFixed(2)}%)` }
    },
  },
  {
    id: 'keeper_heartbeat', title: 'Keeper heartbeat missing or stale', holdMs: 0, retryDelivery: true,
    read: async () => (await readKeeper()).heartbeat,
  },
  {
    id: 'keeper_settlement_backlog', title: 'Keeper is leaving due settlements incomplete', holdMs: 10 * 60_000, retryDelivery: true,
    read: async () => (await readKeeper()).settlements,
  },
  {
    id: 'keeper_bnb', title: 'Keeper wallet low on BNB', holdMs: 0,
    read: async () => {
      const r = await fetch('https://bsc-dataseed.bnbchain.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [KEEPER, 'latest'] }), signal: AbortSignal.timeout(10_000) })
      const bnb = Number(BigInt((await r.json()).result)) / 1e18
      return { bad: bnb < KEEPER_MIN_BNB, detail: `${bnb.toFixed(5)} BNB (alert under ${KEEPER_MIN_BNB}; settles are MegaFuel-sponsored, the balance is the fallback)` }
    },
  },
  {
    id: 'disk', title: 'Disk over 80%', holdMs: 0,
    read: async () => {
      const s = statfsSync('/')
      const used = 1 - s.bavail / s.blocks
      return { bad: used > 0.8, detail: `${(used * 100).toFixed(1)}% used` }
    },
  },
  {
    id: 'pm2_restart_loop', title: 'A Marque process is restart-looping', holdMs: 0,
    read: async () => {
      const list = JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
      const prev = readState().restarts ?? {}
      const now = Date.now()
      const hist = {}
      const looping = []
      for (const p of list.filter((x) => x.name.startsWith('marque-'))) {
        // A successful keys pass exits on purpose; PM2 starts a fresh process after the configured delay.
        if (p.name === 'marque-charters-keys' && p.pm2_env.exit_code === 0) continue
        const n = p.pm2_env.restart_time ?? 0
        const h = (prev[p.name] ?? []).filter((e) => now - e.at < 10 * 60_000)
        if (!h.length || h[h.length - 1].n !== n) h.push({ at: now, n })
        hist[p.name] = h
        if (h.length && n - h[0].n >= 3) looping.push(`${p.name} (${n - h[0].n} restarts in 10 min)`)
      }
      pending.restarts = hist
      return { bad: looping.length > 0, detail: looping.length ? looping.join(', ') : 'no restart loops' }
    },
  },
  {
    // PM2's own ceiling watches only a tsx wrapper for the reference sellers, so their real
    // process tree (wrapper plus child) is summed here against the same 300 MB ceiling.
    id: 'seller_memory', title: 'A reference seller is over its memory ceiling', holdMs: 5 * 60_000,
    read: async () => {
      const list = JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
      const over = []
      const seen = []
      for (const p of list.filter((x) => /^marque-(bound|lattice|sluicegate|redcell|keel|tidemark)$/.test(x.name) && x.pid)) {
        const pids = [String(p.pid), ...execFileSync('pgrep', ['-P', String(p.pid)], { encoding: 'utf8' }).split('\n').filter(Boolean)]
        const kb = pids.reduce((a, pid) => { try { return a + Number(execFileSync('ps', ['-o', 'rss=', '--pid', pid], { encoding: 'utf8' }).trim() || 0) } catch { return a } }, 0)
        const mb = Math.round(kb / 1024)
        seen.push(`${p.name.slice(7)} ${mb}`)
        if (mb > 300) over.push(`${p.name} ${mb} MB`)
      }
      return { bad: over.length > 0, detail: over.length ? over.join(', ') : `MB: ${seen.join(', ')}` }
    },
  },
  {
    // V4.2 L0: the walkthrough must keep proving what it says. Checked every 15 minutes: the featured job has at least
    // one decided chain check, and no number on /judge rendered as "n/a", "not read" or NaN.
    id: 'judge_truth', title: 'The /judge walkthrough shows an unproven or missing number', holdMs: 0,
    read: async () => {
      if (judgeCache && Date.now() - judgeCache.at < 15 * 60_000) return judgeCache.reading
      // MARQUE_ALERTS_JUDGE_BASE points this one signal at another server (the alert drill uses a local stub).
      const base = process.env.MARQUE_ALERTS_JUDGE_BASE || BASE
      const h = await fetch(`${base}/api/v1/judge/health`, { signal: AbortSignal.timeout(20_000), headers: { 'cache-control': 'no-cache' } }).then((r) => { if (!r.ok) throw new Error(`/api/v1/judge/health ${r.status}`); return r.json() })
      const html = await fetch(`${base}/judge?check=${Date.now()}`, { signal: AbortSignal.timeout(30_000) }).then((r) => r.text())
      const text = html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ')
      const blanks = ['n/a', 'not read', 'NaN', 'undefined'].filter((w) => new RegExp(`(^|[^a-z])${w.replace('/', '\\/')}([^a-z]|$)`, 'i').test(text))
      const bad = !h.ok || blanks.length > 0
      const reading = { bad, detail: `${h.job}: ${h.checked} decided, ${h.agreed} agree (${h.state}${h.reason ? `: ${h.reason}` : ''})${blanks.length ? `; /judge shows ${blanks.join(', ')}` : ''}` }
      judgeCache = { at: Date.now(), reading }
      return reading
    },
  },
  {
    // DD 03.3: a dispute needs the voters (the policy guarantees no outcome without a quorum), and a mainnet job that
    // reaches its deadline undelivered means the buyer's refund is due. Private ops chat only; pages again when the set changes.
    id: 'disputes_and_deadlines', title: 'Escrow jobs need attention: disputes or deadlines', holdMs: 0,
    read: async () => {
      const rows = await sql.begin('read only', async (conn) => {
        await conn`set local statement_timeout = '5s'`
        return conn`
          select j.chain_id, j.job_id, j.state, j.expired_at from commerce_job j
          where j.state = 'DISPUTED'
             or (j.state = 'FUNDED' and j.chain_id = 56 and j.expired_at > extract(epoch from now())::bigint - 7 * 86400)`
      })
      return disputeExpiryReading(rows.map((r) => ({ ...r, expired_at: r.expired_at === null ? null : Number(r.expired_at) })))
    },
  },
  {
    id: 'stuck_jobs', title: 'Paid jobs with no successful notify', holdMs: 0,
    read: async () => {
      const rows = await sql`
        select j.chain_id, j.job_id from commerce_job j
        join hire_intent i on i.id = j.intent_id
        join commerce_event e on e.chain_id = j.chain_id and e.job_id = j.job_id and e.name = 'JobFunded'
        where j.state = 'FUNDED' and e.block_time < now() - interval '10 minutes' and e.block_time > now() - interval '2 days'
          and not exists (select 1 from notify_attempt n where n.chain_id = j.chain_id and n.job_id = j.job_id and n.ok)`
      return { bad: rows.length > 0, detail: rows.length ? rows.map((r) => `${r.chain_id}:${r.job_id}`).join(', ') : 'none' }
    },
  },
]

let pending = {}
let judgeCache = null
function readState() { try { return JSON.parse(readFileSync(STATE, 'utf8')) } catch { return {} } }
function writeState(s) { writeFileSync(STATE, JSON.stringify(s, null, 2)) }

async function pass({ print = false } = {}) {
  const state = readState()
  pending = {}
  keeperSnapshot = undefined
  state.signals ??= {}
  for (const s of SIGNALS) {
    let reading
    try { reading = await s.read() } catch (e) { reading = { bad: false, detail: `could not read: ${e.message}`, error: true } }
    if (print) log(`${reading.bad ? 'BAD ' : 'ok  '} ${s.id.padEnd(22)} ${reading.detail}`)
    const cur = state.signals[s.id] ?? { since: null, alerted: false }
    if (reading.bad) {
      cur.since ??= Date.now()
      if (!cur.alerted && Date.now() - cur.since >= s.holdMs) {
        const sent = await telegram(`Marque alert: ${s.title}\n${reading.detail}\n${BASE}/status`, OPS_ONLY.has(s.id))
        cur.alerted = sent || !s.retryDelivery || !TOKEN || !OPS_CHAT
        if (cur.alerted) cur.key = reading.key
      } else if (cur.alerted && reading.key !== undefined && reading.key !== cur.key) {
        // The set of affected items changed while the signal was held (for example a second dispute): page the update.
        await telegram(`Marque alert update: ${s.title}\n${reading.detail}\n${BASE}/status`, OPS_ONLY.has(s.id))
        cur.key = reading.key
      }
    } else if (!reading.error) {
      if (cur.alerted) await telegram(`Marque recovered: ${s.title}\n${reading.detail}`, OPS_ONLY.has(s.id))
      cur.since = null; cur.alerted = false; cur.key = undefined
    }
    cur.detail = reading.detail; cur.at = new Date().toISOString()
    state.signals[s.id] = cur
  }
  if (pending.restarts) state.restarts = pending.restarts
  writeState(state)
}

/*
 * Daily funnel digest, 20:00 in Lagos (WAT, UTC+1, no daylight saving): each Set and Earn funnel event today (since
 * Lagos midnight) and to date, from the anonymous product_event table, plus wallets outside the team with a hire on
 * each network from the public stats API. Sent once per Lagos day; `--digest` sends one now.
 */
const FUNNEL = [
  ['quest_check', 'progress checks'], ['quest_next_click', 'next steps followed'], ['pass_created', 'Marque Passes created'],
  ['practice_funded', 'practice hires funded'], ['practice_delivered', 'practice hires delivered'], ['practice_rated', 'practice hires rated'],
  ['mainnet_funded', 'mainnet hires funded'], ['mainnet_delivered', 'mainnet hires delivered'], ['mainnet_rated', 'mainnet hires rated'],
]
const lagosDay = (ms = Date.now()) => new Date(ms + 3600_000).toISOString().slice(0, 10)
async function digestText() {
  const start = new Date(`${lagosDay()}T00:00:00+01:00`)
  const rows = await sql`
    select name, count(*)::int as total, (count(*) filter (where at >= ${start}))::int as today
    from product_event where name = any(${FUNNEL.map(([n]) => n)}) group by name`
  const by = Object.fromEntries(rows.map((r) => [r.name, r]))
  const lines = FUNNEL.map(([n, label]) => `${label}: ${by[n]?.today ?? 0} today, ${by[n]?.total ?? 0} to date`)
  const outside = []
  for (const [chain, name] of [[56, 'mainnet'], [97, 'testnet']]) {
    try {
      const j = await (await fetch(`${BASE}/api/v1/phase2/stats?chainId=${chain}`, { signal: AbortSignal.timeout(15_000) })).json()
      outside.push(`${name}: ${j.walletsWithHire} outside wallets with a hire, ${j.deposits} deposits, ${j.ratings} ratings`)
    } catch (e) { outside.push(`${name}: stats could not be read (${e.message})`) }
  }
  return `Marque daily digest, ${lagosDay()} (Lagos)\n\nSet and Earn funnel (anonymous events)\n${lines.join('\n')}\n\nOn chain, team wallets excluded\n${outside.join('\n')}\n${BASE}/status`
}
async function maybeDigest() {
  const now = new Date()
  if ((now.getUTCHours() + 1) % 24 < 20) return
  const state = readState()
  if (state.digestDay === lagosDay()) return
  const ok = await telegram(await digestText())
  writeState({ ...readState(), digestDay: lagosDay(), digestAt: now.toISOString(), digestSent: ok })
}

if (args.has('--digest')) {
  const text = await digestText()
  log(text)
  log(JSON.stringify({ sent: await telegram(text) }))
  await sql.end(); process.exit(0)
}

if (args.has('--test')) {
  const sent = []
  for (const s of SIGNALS) {
    let detail
    try { detail = (await s.read()).detail } catch (e) { detail = `could not read: ${e.message}` }
    sent.push({ id: s.id, ok: await telegram(`Marque alert TEST (not an incident): ${s.title}\nCurrent reading: ${detail}`) })
  }
  log(JSON.stringify(sent))
  await sql.end(); process.exit(0)
}
if (args.has('--once')) { await pass({ print: true }); await sql.end(); process.exit(0) }

log(`marque-alerts up, base ${BASE}, telegram ${TOKEN && CHAT ? 'on' : 'OFF (stdout only)'}`)
for (;;) {
  await pass().catch((e) => log('pass failed', e.message))
  await maybeDigest().catch((e) => log('digest failed', e.message))
  await new Promise((r) => setTimeout(r, 60_000))
}
