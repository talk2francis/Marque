/**
 * PM2 process definitions for Marque.
 *
 * One process per worker, plus the web app. Postgres and Redis are native
 * systemd services and are deliberately NOT managed here (AGENTS.md gotcha 10).
 *
 * Secrets come from /root/.marque/secrets.env, which is outside the repo.
 * PM2 has no dotenv of its own, so each app loads it via a tiny preload.
 */
const fs = require('node:fs')
const webRuntime = require('./ops/web-runtime.cjs')

const SECRETS = '/root/.marque/secrets.env'

/** Parse the env file once at config load so PM2 can inject it per app. */
function loadEnv() {
  const out = {}
  if (!fs.existsSync(SECRETS)) return out
  for (const line of fs.readFileSync(SECRETS, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    out[trimmed.slice(0, eq)] = trimmed.slice(eq + 1)
  }
  return out
}

const env = loadEnv()
const ROOT = '/root/marque'
// Name resolution (dns.lookup), file reads and compression share Node's thread pool, four threads by default. A few
// lookups for hosts that no longer resolve can hold all four for seconds, and every other lookup in the process then
// waits behind them. Processes that call many outside hosts get a larger pool (16 Nov, false probe timeouts).
const OUTBOUND_THREADS = { UV_THREADPOOL_SIZE: '16' }
// All web runtimes share the same public walkthrough inputs and projection cache.
// Keep these outside signing environments so keyless readers cannot refresh a different example.
let cacheDomain
try { cacheDomain = `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${fs.readlinkSync('/proc/self/ns/pid')}` } catch { /* Unknown locality retains the ordinary lease expiry. */ }
const publicWalkthrough = { ...webRuntime.walkthrough, ...(cacheDomain ? { MARQUE_CACHE_COORDINATION_DOMAIN: cacheDomain } : {}) }
function releaseOf(directory) {
  try {
    const sha = fs.readFileSync(`${directory}/RELEASE_SHA`, 'utf8').trim()
    return /^[a-f0-9]{40}$/.test(sha) ? sha : ''
  } catch { return '' }
}
// The MCP process holds no private key (V4 invariant 40): key-like and unneeded secrets are dropped, and PM2's shell
// env is filtered (filter_env), so an MCP tool can never reach a signing key even if it were tricked into trying.
const keyless = Object.fromEntries(Object.entries(env).filter(([k]) => !/(_PK$|PRIVATE|MNEMONIC|SEED|WALLET_PASSWORD|TELEGRAM|ANTHROPIC|OPENAI|DEEPSEEK|ELEVENLABS)/.test(k)))

/**
 * The six reference sellers (mainnet and testnet) and the keeper moved to the signing server on 2 Dec 2026 and sign
 * with new wallets there (ops/signer). They are deliberately not in this file, so no PM2 start or restart here can
 * bring back an old seller or a second keeper.
 */
/**
 * Database pool per process: [main, charters]. Postgres allows 100 connections and keeps 3 for superusers. Without
 * these, every process could open 10 (plus 4 for Charters), and a deploy runs both web slots (8 processes) at once.
 * On 29 Nov 2026 the slots ran out during a deploy. ops/db-pools.check.mjs keeps the worst case, with room for the
 * backup, under the limit. Sellers and the edge cache open no database connection; marque-alerts sets its own (2).
 */
const DB_POOLS = {
  'marque-web': [5, 2], 'marque-web-b': [5, 2], 'marque-mcp': [2, 1],
  'marque-probe': [4, 1], 'marque-ingest': [2, 1], 'marque-indexer': [2, 1], 'marque-quotes': [2, 1],
  'marque-classify': [2, 1], 'marque-pancake-watch': [2, 1], 'marque-campaign': [2, 1],
  'marque-conform': [2, 1], 'marque-charters-worker': [2, 2], 'charters-fixture-mm': [2, 1],
}
const withPool = (app) => {
  const pool = DB_POOLS[app.name]
  return pool ? { ...app, env: { ...app.env, PGPOOL_MAX: String(pool[0]), CHARTERS_PGPOOL_MAX: String(pool[1]) } } : app
}

module.exports = {
  apps: [
    {
      name: 'marque-ingest',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/ingest.ts',
      // One process, so PM2's memory limit watches the worker itself (a tsx wrapper
      // spawns a child and PM2 saw only the 19 MB wrapper; P2-11 memory budget).
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production' },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      max_memory_restart: '500M',
      time: true,
      out_file: '/root/.pm2/logs/marque-ingest-out.log',
      error_file: '/root/.pm2/logs/marque-ingest-err.log',
    },
    {
      name: 'marque-probe',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/probe.ts',
      // One process, so PM2's memory limit watches the worker itself (a tsx wrapper
      // spawns a child and PM2 saw only the 19 MB wrapper; P2-11 memory budget).
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production', UV_THREADPOOL_SIZE: '32' },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      max_memory_restart: '400M',
      time: true,
      out_file: '/root/.pm2/logs/marque-probe-out.log',
      error_file: '/root/.pm2/logs/marque-probe-err.log',
    },
    {
      name: 'marque-classify',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/classify.ts',
      // One process, so PM2's memory limit watches the worker itself (a tsx wrapper
      // spawns a child and PM2 saw only the 19 MB wrapper; P2-11 memory budget).
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production' },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      max_memory_restart: '300M',
      time: true,
      out_file: '/root/.pm2/logs/marque-classify-out.log',
      error_file: '/root/.pm2/logs/marque-classify-err.log',
    },
    {
      name: 'marque-pancake-watch',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/pancake-watch.ts',
      // One process, so PM2's memory limit watches the worker itself (a tsx wrapper
      // spawns a child and PM2 saw only the 19 MB wrapper; P2-11 memory budget).
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production' },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      max_memory_restart: '350M',
      time: true,
      out_file: '/root/.pm2/logs/marque-pancake-watch-out.log',
      error_file: '/root/.pm2/logs/marque-pancake-watch-err.log',
    },
    {
      // P2-01: signed ERC-8183 quotes from every seller, on a schedule. Read only.
      name: 'marque-indexer',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/indexer.ts',
      // One process, so PM2's memory limit watches the worker itself (a tsx wrapper
      // spawns a child and PM2 saw only the 19 MB wrapper; P2-11 memory budget).
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production', ...OUTBOUND_THREADS },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      max_memory_restart: '400M',
      time: true,
      out_file: '/root/.pm2/logs/marque-indexer-out.log',
      error_file: '/root/.pm2/logs/marque-indexer-err.log',
    },
    {
      // Charters worker (AGENTS.md section 14): indexes v1 and v2 charters, watches them and asks them to act.
      // New Charters are paused and no charter is armed, so this worker only indexes: every acting path is off, and no
      // key is loaded. charters-keys, which grants and revokes sessions, is not run here.
      name: 'marque-charters-worker',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/charters.ts',
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production', CHARTERS_CHAINS: '56,97', CHARTERS_V2: '1', CHARTERS_ALTANA: '0', CHARTERS_BACKUP: '0', CHARTERS_V2_KINDS: 'none', CHARTERS_SESSION_MASTER: 'none' },
      autorestart: true,
      max_restarts: 20,
      restart_delay: 30000,
      // Startup measured 489 MB RSS while loading the keystores; the old cap killed initialization.
      max_memory_restart: '650M',
      kill_timeout: 120000,
      time: true,
      out_file: '/root/.pm2/logs/marque-charters-worker-out.log',
      error_file: '/root/.pm2/logs/marque-charters-worker-err.log',
    },
    {
      // BSC TESTNET ONLY (R6): moves Marque's labelled fixture pool. Refuses any other chain.
      name: 'charters-fixture-mm',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/charters-fixture-mm.ts',
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production', CHARTERS_FIXTURE_MM: process.env.CHARTERS_FIXTURE_MM || env.CHARTERS_FIXTURE_MM || '' },
      autorestart: true,
      max_restarts: 10,
      restart_delay: 60000,
      // Its keystore startup reached 450 MB RSS before settling below 200 MB.
      max_memory_restart: '650M',
      time: true,
      out_file: '/root/.pm2/logs/charters-fixture-mm-out.log',
      error_file: '/root/.pm2/logs/charters-fixture-mm-err.log',
    },
    {
      name: 'marque-quotes',
      // Finish in-flight quote observations before a maintenance restart.
      kill_timeout: 120000,
      cwd: `${ROOT}/apps/worker`,
      script: 'src/quotes.ts',
      // One process, so PM2's memory limit watches the worker itself (a tsx wrapper
      // spawns a child and PM2 saw only the 19 MB wrapper; P2-11 memory budget).
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production', ...OUTBOUND_THREADS },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      max_memory_restart: '400M',
      time: true,
      out_file: '/root/.pm2/logs/marque-quotes-out.log',
      error_file: '/root/.pm2/logs/marque-quotes-err.log',
    },
    {
      // V4-03: every ERC-8183 job in the Set and Earn window on 56 and 97 (derived), plus
      // @MarqueTradeBot reminders for chats that asked. Never signs or sends a transaction.
      name: 'marque-campaign',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/campaign.ts',
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production' },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      max_memory_restart: '300M',
      time: true,
      out_file: '/root/.pm2/logs/marque-campaign-out.log',
      error_file: '/root/.pm2/logs/marque-campaign-err.log',
    },
    {
      // Re-runs every MCS test on a 24h cycle so a Warrant has a date and can
      // go stale (P10.5C item 4). Depends on the reference agents being up.
      name: 'marque-conform',
      cwd: `${ROOT}/apps/worker`,
      script: 'src/conform.ts',
      // One process, so PM2's memory limit watches the worker itself (a tsx wrapper
      // spawns a child and PM2 saw only the 19 MB wrapper; P2-11 memory budget).
      interpreter: 'node',
      node_args: '--import tsx',
      env: { ...env, NODE_ENV: 'production', CONFORM_DEFER_ON_START: '1', ...OUTBOUND_THREADS },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 30000,
      max_memory_restart: '400M',
      time: true,
      out_file: '/root/.pm2/logs/marque-conform-out.log',
      error_file: '/root/.pm2/logs/marque-conform-err.log',
    },
    // Blue/green web (P2-11): two slots behind Caddy. scripts/deploy-web.sh points
    // releases/slot-<port> at a build, starts the idle slot, health-checks it, switches the
    // Caddy upstream (/etc/caddy/marque-upstream.caddy) and stops the old slot 5 min later.
    ...[['marque-web', '3200'], ['marque-web-b', '3201']].map(([name, port]) => ({
      name,
      cwd: `${ROOT}/releases/slot-${port}/apps/web`,
      script: `${ROOT}/releases/slot-${port}/apps/web/server.js`,
      interpreter: 'node',
      // 16 Nov 2026: AsyncLocalStorage on AsyncContextFrame (the Node 24 default) instead of async_hooks promise hooks.
      // Measured on this release, same 10 Job Rooms x 100 renders, three alternating pairs: 162-181 -> 78-89 ms CPU per
      // render; 18 routes returned the same status and bytes. Next.js 15.5 runs on Node 24, where this is the default.
      node_args: '--experimental-async-context-frame',
      // Four serving processes use more of the existing six-core host. The
      // deployment verifier requires every configured worker to initialize.
      instances: webRuntime.instances,
      exec_mode: 'cluster',
      // Set and Earn runs on BSC mainnet (P2-05 step 8); testnet 97 stays as staging.
      env: { ...env, ...OUTBOUND_THREADS, NODE_ENV: 'production', PORT: port, HOSTNAME: '127.0.0.1', MARQUE_RELEASE_SHA: process.env.MARQUE_RELEASE_SHA || '', MARQUE_ROOT: ROOT, MARQUE_CAMPAIGN_CHAIN: '56', NEXT_PUBLIC_MARQUE_CAMPAIGN_CHAIN: '56', MARQUE_MCP_UPSTREAM: 'http://127.0.0.1:3297/api/mcp',
        // /judge (V4.2 L0): the featured job is an outside buyer's, chosen as the eligible mainnet job with the most decided
        // checks that all agree (56903, Keel, 3 of 3); the quest example is a team wallet, labelled on the page.
        ...publicWalkthrough },
      autorestart: true,
      max_restarts: 50,
      restart_delay: 3000,
      // 1200M (3 Nov 2026): the catalog memo, ladders and standing evidence sit at 720 to 770 MB per worker, so the
      // former 800M cap restarted a live worker every hour or two (brief timeouts and restart-loop alerts). The
      // server keeps over 5 GB available with both slots at this cap.
      max_memory_restart: '1200M',
      time: true,
      out_file: `/root/.pm2/logs/${name}-out.log`,
      error_file: `/root/.pm2/logs/${name}-err.log`,
    })),
    {
      // Hosted MCP server (V4-10): the same release as the live web slot (releases/mcp), on 127.0.0.1:3297, without keys.
      // The web slots forward POST /api/mcp here; scripts/deploy-web.sh moves it with each release and each rollback.
      name: 'marque-mcp',
      cwd: `${ROOT}/releases/mcp/apps/web`,
      script: `${ROOT}/releases/mcp/apps/web/server.js`,
      interpreter: 'node',
      node_args: '--experimental-async-context-frame', // same as the web slots (16 Nov 2026)
      env: { ...keyless, ...publicWalkthrough, ...OUTBOUND_THREADS, NODE_ENV: 'production', PORT: '3297', HOSTNAME: '127.0.0.1', MARQUE_ROOT: ROOT, MARQUE_RELEASE_SHA: releaseOf(`${ROOT}/releases/mcp`), MARQUE_REFRESH_READ_MODELS: '1', MARQUE_CAMPAIGN_CHAIN: '56', NEXT_PUBLIC_MARQUE_CAMPAIGN_CHAIN: '56' },
      filter_env: true,
      autorestart: true,
      max_restarts: 50,
      restart_delay: 3000,
      // Production warm-up sampled 945 MB RSS before settling near 443 MB.
      // Leave room for startup inside the existing VPS; other process budgets stay unchanged.
      max_memory_restart: '1200M',
      time: true,
      out_file: '/root/.pm2/logs/marque-mcp-out.log',
      error_file: '/root/.pm2/logs/marque-mcp-err.log',
    },
    {
      // The edge cache (ops/edge, docs/operations/EDGE-CACHE.md): Caddy sends reads here first and falls back to the
      // web slot when it is down. It serves repeat anonymous reads from memory and asks the web slot for at most
      // four renders at a time. No secret and no database: its environment is these public values only.
      name: 'marque-edge',
      cwd: ROOT,
      script: `${ROOT}/ops/edge/server.mjs`,
      interpreter: 'node',
      env: { NODE_ENV: 'production', EDGE_PORT: '3190', EDGE_MAX_MB: '256', EDGE_ORIGIN_CONCURRENCY: String(webRuntime.instances), EDGE_BACKGROUND_CONCURRENCY: '2' },
      filter_env: true,
      autorestart: true,
      max_restarts: 50,
      restart_delay: 1000,
      // The store is capped at 256 MB of bodies; this leaves room for buffers in flight.
      max_memory_restart: '700M',
      kill_timeout: 5000,
      time: true,
      out_file: '/root/.pm2/logs/marque-edge-out.log',
      error_file: '/root/.pm2/logs/marque-edge-err.log',
    },
    {
      // P2-11 item 5, LAUNCH-RUNBOOK 3: indexer lag, seller quotes, hireable per category,
      // 5xx rate, keeper BNB, disk, restart loops, stuck jobs. Telegram when configured.
      name: 'marque-alerts',
      cwd: ROOT,
      script: `${ROOT}/ops/marque-alerts.mjs`,
      interpreter: 'node',
      autorestart: true,
      max_restarts: 50,
      restart_delay: 10000,
      max_memory_restart: '300M',
      time: true,
      out_file: '/root/.pm2/logs/marque-alerts-out.log',
      error_file: '/root/.pm2/logs/marque-alerts-err.log',
    },
    {
      // P11 item 4 — health monitor: /status + each agent /health every 60s,
      // Telegram alert on two consecutive failures.
      name: 'marque-health',
      cwd: ROOT,
      script: `${ROOT}/ops/health-monitor.sh`,
      interpreter: 'bash',
      autorestart: true,
      max_restarts: 100,
      restart_delay: 10000,
      time: true,
      out_file: '/root/.pm2/logs/marque-health-out.log',
      error_file: '/root/.pm2/logs/marque-health-err.log',
    },
  ].map(withPool),
}
