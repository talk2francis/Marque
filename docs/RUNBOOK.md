# Marque operations runbook

### One-shot external capacity tests (11 November 2026)

`scripts/load/night-controller.mjs <private-config.json>` uses the operator's existing GitHub CLI authentication to dispatch the manual-only `capacity.yml` workflow. The private config contains only `release` (exact live SHA), `notBefore` (UTC ISO time) and `out` (new evidence directory). It exports no VPS credentials or database data. Run it from the repository with Node 22, `gh` and `pm2` on PATH, under a dated systemd service/timer with `Persistent=true` and an explicit UTC `OnCalendar`. Never run this command early to test it: its time guard rejects early/late starts. Use workflow input `dry_run=true` for setup checks; that path makes no production HTTP requests. Update the pinned release only after deployment acceptance. Preserve raw failed artifacts and record timer/run IDs, generator location, exact release, workload hash, status codes and whether each hold completed. The default dry run prevents accidental load from an unconfigured manual dispatch.

Written for whoever operates this next; assume that is not the person who built
it. If BNB or anyone else adopts Marque, they run it from this page.

Everything is one VPS: Caddy → PM2 → Node + a native PostgreSQL 16 and Redis 7.
No containers, no cloud control plane.

---

### Edge cache, host tuning and probe settings (16 November 2026)

- **Edge cache:** `pm2 restart marque-edge` applies an `ops/edge` change without a web build, but starts the cache empty; a deploy's slot switch does not. Health `curl -s 127.0.0.1:3190/__edge/health`, counters `/__edge/stats`. Pass everything through: `curl -s -X POST '127.0.0.1:3190/__edge/cache?mode=off'`. Stop it and Caddy serves the slot directly within five seconds.
- **Host network:** `/etc/sysctl.d/90-marque-web-tcp.conf` sets CUBIC, `fq_codel` and no slow start after idle; `marque-initcwnd.service` sets an initial congestion window of 80 and re-applies `fq_codel` on eth0 at boot. `fq` paced every connection to about 4 Mbit/s and made large pages slow to arrive. Revert: set `default_qdisc = fq`, run `tc qdisc replace dev eth0 root fq`, and change the unit back to `initcwnd 40`.
- **Memory:** `/etc/sysctl.d/91-marque-vm.conf` (swappiness 10, compaction only on demand).
- **CPU priority:** `marque-worker-priority.timer` runs `/opt/marque-ops/worker-priority.sh` every minute: background workers at nice 10, MCP at 5, the edge at -5, on every thread; Caddy runs at -5 through `/etc/systemd/system/caddy.service.d/marque-priority.conf`. Web and Postgres stay at 0. Revert: disable the timer and delete the drop-in.
- **Probe:** `PROBE_MAX_PER_HOST_PER_CYCLE` (120), `PROBE_RETRY_DEAD_SLOTS` (40), `PROBE_PER_HOST_RPS` (1) and `PROBE_PER_HOST_CONCURRENCY` (2). Cycle logs report `softFailures`, `confirmed`, `recovered`, `skippedDeadline` and `deferredHostDown`.
- **Load tests:** wait until the previous web slot has stopped (`pm2 jlist`) before starting `scripts/load/night-controller.mjs`; its guard cancels a run when a persistent process changes mid-test, as on 16 November. Record every run, passed or not, in `docs/evidence/capacity-record.json`; the page reads it at runtime.

## 0. Where things are

| | |
|---|---|
| Repo | `/root/marque` (lowercase, `ecosystem.config.cjs` hardcodes it) |
| Env / secrets | `/root/.marque/secrets.env` (0600, **not** in git) |
| Process manager | PM2 as root; config `ecosystem.config.cjs`; logs `/root/.pm2/logs/` |
| Web server | Caddy, `/etc/caddy/Caddyfile`, proxies `marque.trade` → `127.0.0.1:3200` |
| Database | PostgreSQL 16, local socket, db `marque`, role `marque` (NOT superuser) |
| Superuser | `sudo -u postgres psql` (peer auth), for CREATE/DROP DATABASE only |
| Backups | `/root/marque-backups/` + `/var/backups/marque/`, 7-day rotation |
| Ops scripts | `/root/marque/ops/` |
| Swap safety net | `/root/.marque-swap` (4 GiB), enabled by `marque-swap.service` |
| Deploy | `scripts/deploy-web.sh` (build + `pm2 delete && pm2 start` + asset verify) |
| Live | https://marque.trade |
| Reference agents | served on paths `/agents/<slug>/*` → local ports 8610 to 8614 |
| Film media | `/var/www/marque-media/film/`, served by Caddy at `/media/film/` (section 2a) |

---

## 1. How to restart

**One app:**
```
pm2 restart marque-web            # or marque-ingest, marque-probe, marque-bound, ...
pm2 logs marque-web --lines 100   # tail its log
```

**Everything:**
```
cd /root/marque
pm2 restart ecosystem.config.cjs
```

**After editing `ecosystem.config.cjs` or when `pm2 reload` won't pick up a new
`server.js`**; `reload`/`restart` do NOT reliably swap the Next standalone
build:
```
pm2 delete marque-web && pm2 start ecosystem.config.cjs --only marque-web
pm2 save
```

**After a reboot**; systemd unit `pm2-root.service` runs `pm2 resurrect`
automatically from `/root/.pm2/dump.pm2`. If it didn't:
```
systemctl status pm2-root
pm2 resurrect
```
Verified: `pm2 kill && pm2 resurrect` brings all 12 apps back and the site
returns 200 (2026-09-08).

PM2 itself and every child must appear under `/system.slice/pm2-root.service`,
not `user.slice` or an SSH session. Check with:
```
cat /proc/$(cat /root/.pm2/pm2.pid)/cgroup
```
If it is in a login session, run `systemctl restart pm2-root`; the saved dump
brings the 12 apps back under system supervision.

**Caddy:**
```
systemctl reload caddy      # after a Caddyfile edit
caddy validate --config /etc/caddy/Caddyfile
```

---

## 2. How to deploy a change

```
cd /root/marque
git pull
set -a && . /root/.marque/secrets.env && set +a
bash scripts/deploy-web.sh      # builds, swaps the PM2 app, verifies an asset resolves 200
```
`deploy-web.sh` is the only correct path. A bare `pnpm build` rewrites
`apps/web/.next` while the running server serves `_next/static` from it → the
live site 400s its CSS/JS for the ~3 minutes of the build. Always build **through
the deploy script**, which builds then swaps atomically.

During judging (Sep 9 to 23) assume **FROZEN**: uptime, monitoring, security
patches and bug fixes only. Data accrual; the index staying fresh, probes,
sealed calls resolving, self-serve listings, real hires; is the product
operating normally and continues regardless. No new features or redesigns
without a written yes from Francis. See `docs/SUBMISSION.md` for the standing
post-deadline rule and the organisers' answer once it arrives.

---

## 2b. Daily checks and Warrant renewal (3 Nov 2026)

The conform worker (`marque-conform`) runs both at 02:00 UTC; run either by hand from `apps/worker` with the secrets loaded:

```
pnpm tsx src/conform.ts --once --checks            # due agents only (daily; 48 h after a miss; weekly after three)
pnpm tsx src/conform.ts --once --checks --force    # every hireable agent now, both networks
pnpm tsx src/conform.ts --once --checks --force 56:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432:341556   # named agents
pnpm tsx src/conform.ts --once --renew             # retest outside passes older than 72 hours
```

Each check stores a row in `agent_check` (verdict, request, response, hashes). An operator who asks not to be checked goes in `CHECK_OPTOUT` (comma-separated agent ids) in `secrets.env`; then restart `marque-conform`. The marketplace reads checks through a two-minute cache (`agent:standing:v1`).

## 2a. Film media (the launch film, 27 Oct 2026)

The film on `/` and `/film` plays from files Caddy serves from disk, outside the app and outside git:

| | |
|---|---|
| Files | `/var/www/marque-media/film/` (content-hashed names, plus `SHA256SUMS`) |
| URL | `https://marque.trade/media/film/<file>` |
| Caddy | `ops/media.caddy`, installed as `/etc/caddy/marque-media.caddy` and imported in the marque.trade block above the web upstream |
| Caddy (build files) | `ops/next-static.caddy`, installed as `/etc/caddy/marque-next-static.caddy` and imported right after the media import; `scripts/deploy-web.sh` copies each release's `/_next/static` files to `/var/www/marque-next` before switching traffic, so Caddy serves them without Node (files untouched for 30 days are pruned) |
| Manifest | `apps/web/lib/film-media.json` (which file the site plays; never edit by hand) |
| Check | `node scripts/film-verify.mjs --dir /var/www/marque-media/film --url https://marque.trade` |

There is one cut per day count (9 to 1 days left, and the final 24 hours), each in AV1 and H.264.
`lib/film.ts` picks the cut by the Campaign Dock's clock at the moment someone presses play, so the
film's countdown is always today's. After the close it plays the film as posted on 27 Oct.

To replace the media: unpack the new pack into the directory (old files can stay; they are never
requested once the manifest moves on), commit the new manifest, deploy, then run the check above.
The files are not first-party observations; the pack they came from is the backup.

## 2c. Refund commitment for reference agents (D1, 29 Nov 2026)

**The promise** (`apps/web/lib/refund-commitment.ts`, shown in the terms, docs, FAQ and hire sheet):

> For jobs by Marque's own agents, from 29 November 2026: if you dispute in time and the voters don't
> decide, Marque's agent won't collect the payment, and you can reclaim it in full from the escrow once
> the job expires (the Refund button in the Job Room, or directly on chain). If the payment reaches our
> agent anyway, for example because someone else settles the job, Marque refunds you in full within 7
> days of that payment. If the escrow has already refunded you, there is nothing more to pay.

It is paid by Marque, not by the escrow, and does not cover agents run by anyone else.

**Our side must not settle these jobs.** On a disputed job, the keeper settles only when the reject quorum
is reached (`apps/worker/src/keeper-rule.ts`). Marque's agents have no automatic settlement, but an
operator can settle by hand. **Never run `bag erc8183 settle`, or call `settle` from any team wallet, on a
disputed job unless its reject quorum is reached.**

**"Do not decide"** means the policy's reject quorum was not reached. Voters can only vote to reject
(`VoteCast` and `QuorumReached` carry reject votes only). Without a quorum, the result depends on who
acts first: after the window anyone can settle, which pays the agent. If nobody has settled when the job
expires, the buyer can call `claimRefund` and the escrow refunds them in full (fork test, 29 Nov 2026).

**Find them.** There is no automatic alert yet: run this every day until there is one. The addresses are
the owners in `config/first-party.json`; update them here whenever a seller wallet is rotated, and keep
the old address until its last job has settled.

```sql
with d as (
  select chain_id, job_id, min(block_time) as disputed_at from commerce_event where name = 'Disputed' group by 1, 2
), s as (
  select chain_id, job_id, min(block_time) as delivered_at from commerce_event where name = 'JobSubmitted' group by 1, 2
)
select j.chain_id, j.job_id, j.client as refund_to, j.token, j.budget_raw, j.state, s.delivered_at, d.disputed_at,
       exists (select 1 from commerce_event p where p.chain_id = j.chain_id and p.job_id = j.job_id and p.name = 'PaymentReleased') as paid_to_agent,
       exists (select 1 from commerce_event r where r.chain_id = j.chain_id and r.job_id = j.job_id and r.name = 'Refunded') as refunded_by_escrow
from d join commerce_job j using (chain_id, job_id) left join s using (chain_id, job_id)
where lower(j.provider) in (
  '0x5b1c9fbc684a1722bb5c66c0b22f149da69768d6', '0x5aaf7b5b2170986c59279682bd714c475ae8c718',
  '0x253f7ad5d52099c4a2293418a661e9974dfb5e84', '0xdf1074a272c53a1a10b96fa0201eb58bbbaafe00',
  '0x1f0d0ef5a279888e3b86c8a99a8a99f19fcec587', '0x8122991297dc98dc5c735fde90a501528922afdc',
  '0x8bbbcaeb2db5cc7483541bcf49b44c0ce9b10cbb', '0x9836825c48713acc7fc27e2e1674e96ea56f7e4f',
  '0xa6e73f468cda31f95f7ca33068ab39d5b6a73656', '0x2bc3621625387385804a674aff9794e3151115ab',
  '0x9848d619d26ec15ee3d553d30aaae2df31ba9e0c', '0x477141af409cc0d7f03084c4ad3bd647d8517273')
order by d.disputed_at;
```

**For each row disputed on or after 29 November 2026:**

1. Read the chain, not only the database. On the OptimisticPolicy for that network, `disputed(jobId)`
   must be true. The window closes at `submittedAt(jobId) + disputeWindow()`, and `Disputed` must be
   in a block before then. Write down that date and the job's expiry (`expiredAt` in `getJob(jobId)`).
2. If `rejectVotes(jobId)` has reached `disputeQuorumSnapshot(jobId)`, the voters decided. The escrow
   refunds the buyer when the job settles, so **Marque pays nothing**. Check that it settled and stop here.
3. Otherwise, read the job on chain again, then check its events:
   - **`Refunded`:** the escrow has already refunded the buyer. **Marque pays nothing.** Record it and stop.
   - **`PaymentReleased` to a Marque agent:** confirm it in the transaction. The refund is due **7 days
     after that payment**. Write the date down and go to step 4.
   - **Neither:** nothing is due yet, so do not pay: the buyer could also be refunded by the escrow and
     would be paid twice. The buyer can use the Refund button once the job expires. Check again every day.
4. Check that this job has not been refunded already, in the private refund log and in token transfers
   to the buyer.
5. Francis sends the refund from a team wallet: the same token, the full `budget_raw`, to the job's
   `client` address, on the same network. Read all three from `getJob(jobId)` on AgenticCommerce. Never
   use an address from a message. No script or worker sends refunds, and the backup maintainer never
   signs one. A mainnet refund needs Francis's written approval for that exact payment.
6. Record the job id, dispute, settlement and refund transactions, amount and dates in the private
   refund log. If the buyer contacted Marque, reply with the refund transaction.

If Francis is unreachable, the backup maintainer gathers steps 1 to 4 and posts them with the due date
in Marque Ops. They do not pay it.

## 3. Backups and restore

**Nightly** (cron, 03:17 server local time, Europe/Berlin): `ops/pg-backup.sh`
writes `pg_dump | gzip` to both backup directories with local seven-day rotation.
When `CHARTERS_DATABASE_URL` names a separate database, both databases receive local copies. With owner-approved `MARQUE_CHARTERS_OFFSITE=1` in protected backup settings, Charters follows the existing encrypted offsite path too. `OFFSITE_LATEST` advances only after both uploads verify; `OFFSITE_MARKETPLACE_LATEST` records the main dump independently.
The configured offsite destination is Google Drive through rclone. Each dump is
encrypted with age before upload, checked against the remote, and only then
advances `OFFSITE_LATEST`. This is separate from the local `LATEST` receipt.
It is a Drive backup, not a Google Cloud Storage bucket.
Retention on Drive (`ops/backup-retention.mjs`, run after each verified upload): the newest
copy of each of the newest 14 days, of each of the newest 8 ISO weeks, and the earliest copy of
every month forever, per prefix. Counting is by copies present, so failed nights never age out
good copies; the newest copy is never deleted; Drive keeps deleted files in its trash for 30
days. `MARQUE_BACKUP_RETENTION=0` in `backup.env` turns it off. Dry run:
`node ops/backup-retention.mjs --remote "$MARQUE_BACKUP_REMOTE"`. Cron follows the server
timezone, so its UTC time changes with daylight saving.

Observed 1 November 2026: the `20261101T021701Z` dump exists in both local
directories; the encrypted offsite copy was verified at `02:40:58Z` and both
receipts name that dump. Check current logs and receipts before reporting a later
backup successful. Keep remote configuration and encryption material private.

**Restore-test** (cron, Mondays 04:42 server local time): `ops/pg-restore-test.sh` restores
the newest dump into a throwaway database, compares row counts against
production, checks every first-party table came back non-empty, drops the
scratch db. Last observed run: PASS for `marque-20261026T021702Z.sql.gz`.

**To actually restore production** (only if the database is lost):
```
set -a && . /root/.marque/secrets.env && set +a
# stop writers first
pm2 stop marque-ingest marque-probe marque-classify marque-conform marque-pancake-watch marque-web
# recreate the db (as the superuser) and restore as the marque role
sudo -u postgres psql -c "DROP DATABASE IF EXISTS marque WITH (FORCE);"
sudo -u postgres psql -c "CREATE DATABASE marque OWNER marque;"
LATEST=$(ls -1t /root/marque-backups/marque-*.sql.gz | head -1)
gunzip -c "$LATEST" | psql "$DATABASE_URL"
pm2 start ecosystem.config.cjs
```

### Two data tiers: treat them differently (AGENTS.md invariant 12)

- **Derived state**; `agent`, `agent_service`, `agent_category`, `ingest_cursor`
  (and `funnel_snapshot`, append-only). Rebuildable by running ingest from
  cursor zero. `ops/rebuild-drill.sh` proves this into a scratch db and confirms
  the ingest code path has **no** insert/update/delete against any first-party
  table. Last run: PASS.
- **First-party observations**; `probe`, `conformance_result`, `receipt`,
  `run`, `run_event`, `benchmark_run`, `sealed_call`, `pool_tick_observation`,
  `builder_listing`, `product_event`. **These cannot be reconstructed from
  anything.** They are measurements Marque made. They are covered only by the
  nightly dump + the restore test. **No code path may delete one.** If you find
  one, remove it.

---

## 4. Monitoring and alerts

`marque-health` (PM2) runs `ops/health-monitor.sh` on a 60s loop. It checks
`/status`, `/api/v1/funnel`, and each reference agent's `/health`. On **two
consecutive failures** of any check it sends one Telegram message; it sends one
recovery message when the check clears.

**To arm Telegram alerts**; add to `/root/.marque/secrets.env`:
```
TELEGRAM_BOT_TOKEN=<from @BotFather>
TELEGRAM_CHAT_ID=<your numeric chat id; message @userinfobot to get it>
MARQUE_TELEGRAM_THREAD_ID=<forum topic id; optional>
```
then `pm2 restart marque-health`. Without them it still logs failures to
`/root/.pm2/logs/marque-health-out.log`; it just can't page anyone.

Since 1 November every pager (`marque-health`, `marque-alerts` and the unpriced alarm in
`marque-quotes`) posts into the community group's "Marque's health status" topic
(`MARQUE_TELEGRAM_THREAD_ID=252`), never its General chat, which is for people asking
questions. A topic's id is the message id of its "topic created" service message: open the
topic's first message link (`t.me/<group>/<id>`). Restart all three processes after changing it.

### What each alert means

| Alert | Likely cause | First move |
|---|---|---|
| `status failing` | web process down, or DB unreachable | `pm2 restart marque-web`; `pm2 logs marque-web`; `psql "$DATABASE_URL" -c "select 1"` |
| `api-funnel failing` | DB slow / out of connections | check `pg_stat_activity`; `systemctl status postgresql`; restart web |
| `agent-<name> failing` | that agent process crashed or its port is stuck | `pm2 restart marque-<name>`; `pm2 logs marque-<name>`; check `WALLET_PASSWORD` / keystore in `agents/<name>/.studio/` |
| several at once | RPC pool exhausted, or the box is out of memory | `free -m`; `pm2 logs`; see §6 |

### An agent is down at 3am

1. `pm2 restart marque-<name>` and watch `pm2 logs marque-<name> --lines 50`.
2. If it dies on boot: the usual cause is the Web3 keystore or `WALLET_PASSWORD`
   in `agents/<name>/.studio/.env.local`. `node scripts/make-agent-keystores.mjs`
   regenerates all five keystores (new addresses; then re-fund with tBNB and
   re-run `scripts/register-agents-direct.mjs --go`).
3. If only the *path* 502s but the process is up: Caddy lost the upstream ;
   `systemctl reload caddy`.
4. The site works without any agent. The marketplace still lists third parties;
   the affected category just loses its reference counterparty until it is back.
   Do not stay up all night for it.

### Capability-evidence migrations and re-probe

Migrations must run through `pnpm --filter @marque/db migrate`; never replay
individual SQL files. Migration 0012 adds service-scoped protocol evidence and
0013 adds immutable pre-acceptance run rejections. Before migrating, create a
new timestamped `pg_dump` in both configured backup locations and verify both
hashes. Pause `marque-probe` while the probe index is built, then restart it.

The probe worker is append-only and resumable. On boot it prioritises services
whose latest observation predates the current capability model, with MCP/A2A
and classified category supply first. The public funnel must always show how
many exact services and identities have fresh-model evidence; never relabel a
partial sweep as the global callable population.

---

## 5. Rotating keys

Private keys live only in `/root/.marque/secrets.env` and the agent keystores.
None is in git.

| Key | Where | To rotate |
|---|---|---|
| `MARQUE_TESTNET_PK` (operator, anchors + seals + charter grants) | `secrets.env` | `bag wallet new` or generate fresh; fund with tBNB; update `secrets.env`; `pm2 restart all`. Old anchors stay valid; new ones use the new signer. |
| Reference-agent wallets | `agents/<slug>/.studio/wallets/*.json` + `WALLET_PASSWORD` in `.env.local` | `node scripts/make-agent-keystores.mjs`, re-fund, re-register (`scripts/register-agents-direct.mjs --go`), `pm2 restart marque-<slug>` |
| Deployer PK (mainnet proof) | never written to disk, passed inline as `PROOF_PK=0x…` | generate fresh, move funds, use the new one inline |
| `SCAN_API_KEY` (8004scan) | `secrets.env` | reissue in the 8004scan dashboard; `pm2 restart marque-ingest marque-web` |
| `DEEPSEEK_API_KEY` (classifier only, never signs, never prices) | `secrets.env` | reissue at DeepSeek; `pm2 restart marque-classify` |
| DB password | `secrets.env` `DATABASE_URL` | `sudo -u postgres psql -c "ALTER ROLE marque PASSWORD '…'"`; update `secrets.env`; `pm2 restart all` |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | `secrets.env` (optional) | public value; set it to enable WalletConnect mobile in the nav wallet, then redeploy |

After any `secrets.env` change: `pm2 restart all` (env is read at process start).

---

## 6. Circuit breakers and rate limits (already in place)

- **RPC**; `packages/chain/src/pool.ts` `RpcPool`: round-robins 6 endpoints,
  benches one for 30s after 2 consecutive faults, distinguishes an endpoint
  fault from a revert (a revert is not retried elsewhere). `maxAttempts` per
  request = min(pool size, 4). This is the RPC circuit breaker; a dead endpoint
  fast-fails to the next.
- **Reads never fail on one bad item**; `multicallAllowFailure` returns per-call
  status, so reading 300 positions does not blow up on one stale NFT.
- **8004scan**; the ingest worker runs on a per-minute / per-day request
  budget (`budgetMinute` / `budgetDay` in its logs); when 8004scan errors it
  logs and sleeps to the next tick rather than hammering. The marketplace reads
  from our own DB, never live from 8004scan, so an 8004scan outage degrades
  *freshness*, not availability.
- **LLM (DeepSeek)**; used only by `marque-classify`, on a small per-run USD cap
  (`classifySemanticPass({ usdCap })`). It never signs and never prices. An LLM
  outage stops new semantic reclassification; nothing else.
- **Rate limits**; `apps/web/lib/limits.ts`: charter grants 2/min per IP and a
  Postgres-durable daily ceiling (`MARQUE_DAILY_GRANT_CAP`, default 40); the free
  conformance test 6/min; the claim rail 15/min. The `/api/v1/ledger/manual`
  intake and `/api/v1/events` have their own burst limiter.
- **Position reads**; a 12s in-process response cache on
  `/api/v1/pancakeswap/<address>` collapses concurrent reads of the same address.

### Load

`ops/load-test.sh`; 50 concurrent position reads for arbitrary addresses. Last
run (2026-09-08): 50/50 returned 200, site healthy immediately after, latency
p50 ~17s / max ~32s under 50× concurrency (single-request baseline ~2s). It does
not fall over; latency degrades gracefully because the RpcPool spreads load and
benches slow endpoints. A production deployment should add a paid archive RPC
and lengthen the position-read cache.

### Out of memory

The box has 12 GB plus a 4 GiB emergency swap file managed by
`ops/marque-swap.service`. The build (`next build`) plus headless Chromium,
Vitest workers and several interactive coding agents can still create severe
memory pressure. Symptoms: workers logging one line then dying, the audit tool
being "stopped for low memory", or `journalctl -k` reporting an OOM kill.
Check `free -m`, `swapon --show`, and `systemctl status marque-swap`; stop stray
build/test processes and never run an audit during a deploy. Swap is a safety
net for a short spike, not permission to run unbounded concurrent builds.

---

## 7. Security posture (summary: full detail in `docs/SECURITY.md`)

- Reads are unprivileged; browsing, comparing, previewing sign nothing.
- The only signature is a charter grant, and it is scoped (allowlist + cap +
  expiry) enforced *before* signing.
- The LLM never signs and never prices.
- Every outbound call to an agent endpoint goes through `safeFetch()` with the
  SSRF guard: no private / loopback / link-local / CGNAT / cloud-metadata
  targets, no redirects, a hard timeout, a size cap.
- Agent-supplied metadata is untrusted and never rendered as HTML.
- Headers: CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options`,
  `Referrer-Policy`, `Permissions-Policy`, COOP; set in `apps/web/next.config.mjs`.
- SSH: key-only since 27 November 2026 (password and keyboard-interactive login
  off, public-key authentication required), plus `fail2ban`, `ufw` (SSH
  rate-limited, C2 IPs blocked outbound), an immutable empty
  `/etc/ld.so.preload`, and `marque-janitor.service` (a 20s watchdog). This box
  was root-compromised in early September 2026 before the hardening; the entry
  route was not established, because authentication logs from that time were not
  kept. The recovery and the eradication are in `docs/DEVIATIONS.md`
  (REC-01..06).
  After the rebuild on 7 September, hostile code returned to the new server that evening and again on 8 and 9 September. It was removed, and a watchdog stopped later attempts; nothing has been seen since 9 September. SSH has been key-only since 27 November 2026.

---

## 8. Quick diagnostics

```
pm2 status                                   # every process, restart counts
pm2 logs --lines 60                          # everything, tail
curl -s https://marque.trade/status          # the honest degradation page
curl -s https://marque.trade/api/v1/funnel   # is the DB answering
psql "$DATABASE_URL" -c "select now()"        # is the DB up
free -m ; df -h /                             # memory, disk
systemctl status caddy postgresql pm2-root marque-janitor
tail /var/log/marque-backup.log /var/log/marque-restore-test.log
sudo fail2ban-client status sshd
```


### Charters film, 10 November 2026

`node scripts/film-prepare-charters.mjs /root/charters-film <output-directory>` checks the uploaded SHA256SUMS, produces H.264 and AV1 MP4s with faststart and audio, a one-frame-per-second storyboard, responsive posters and an end-card JPEG, then generates the manifest's `charters` entry. It preserves the launch entries. Publish only the content-hashed files referenced there to the existing media directory; keep the uploaded original and source ZIP outside git. No Caddy route change is needed. Run `scripts/film-verify.mjs` on disk and over HTTP for both films after publication.

`/charters` shows the film on load without fetching video bytes until intent. `/charters/chapters.vtt` serves its chapter track; `/film?film=charters#charters-film` has its transcript and download. The launch player, date-based selection and old chapter URL retain their behavior.
