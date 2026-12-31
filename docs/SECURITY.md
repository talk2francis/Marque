# Current release security boundaries, 18 October 2026

The dated Phase1 account below is historical. Current buyer signatures include ERC8183 create/register/budget/exact token approval/fund and job recovery/rating actions, signed by the connected buyer. No server buyer key is accepted. Fee escrow bounds the service payment, not strategy capital. New native action grants/execution and the unproven Altana provider are disabled; historical reads/revocation remain. The judge walkthrough performs reads only. See `vnext/P10_AUTHORITY_CONTRACT.md`.

Current exact quotes distinguish cryptographically signed negotiation from identity-checked unsigned terms. Explicit expiry is never renewed; unsigned server lifetime is capped. Owner listing GETs have no writes, publication reuses owner authorization and fresh registry proof. Current receipt content digests use versioned SHA256; digest match, chain anchoring, quality and paid state are separate facts. HTTP-payment discovery is beta inspection only and cannot execute tasks. See `vnext/P01A_INTEGRITY_CONTRACT.md`, `P04_RECEIPT_CONTRACT.md` and `P13_READ_CLIENT_CONTRACT.md`.

The current release mechanism is two loopback standalone slots with a sanitized Caddy router-state mirror and graceful upstream reload, not the older directory-swap account below. Health requires complete transport as well as HTTP200. Existing observations and releases are preserved. A current-code manifest is reproducible but does not authenticate the whole deployed source or make the issuer independent. First-party append-only policy is not a database access-control or anti-tamper guarantee against a compromised writer; independent verification needs original bytes and external chain evidence.

Dependency advisories below are dated, not a current clean-audit claim. The release checkpoint records current checks and unresolved limits. No security certification, guaranteed outcome or official campaign eligibility is claimed.

---

# Security model

Written for someone who will try to break it. It covers the four boundaries that
matter: outbound calls to agent endpoints (SSRF), the signing boundary, private
key handling, and what the LLM is and is not allowed to do.

The threat that shapes the design: **an ERC-8004 identity costs a few cents to
register, and its service URL is attacker-controlled.** Every agent endpoint
Marque fetches is hostile input. The system that fetches it also runs Postgres,
Redis and four other products on the same VPS.

---

## 1. SSRF: `safeFetch()`

`packages/probe/src/safe-fetch.ts` is the **only** path from Marque to an agent
endpoint. The probe worker, the conformance runner, the identity resolver and
execution all go through it. There is no `fetch(agentUrl)` anywhere else; a test
(`safe-fetch.test.ts`, `redirect.test.ts`) and code review enforce that.

What it does, in order:

1. **Resolve DNS first, check every A/AAAA record.** A hostname that resolves to
   a private range is rejected before a socket opens. If a host round-robins
   between a public and a private address, that is a coin flip we refuse; *all*
   resolved addresses must pass.
2. **Denylist of reserved ranges, not an allowlist of public ones.** Blocked:
   `0.0.0.0/8`, `10/8`, `127/8`, `100.64/10` (CGNAT), `169.254/16` (link-local,
   *including* `169.254.169.254`), `172.16/12`, `192.0.0/24`, `192.0.2/24`,
   `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`,
   everything `>= 224`. IPv6: `::`, `::1`, `fe80::/10`, `fc00::/7`, `ff00::/8`,
   `2002::/16` (6to4), `64:ff9b::/96` (NAT64).
3. **IPv4-mapped IPv6 in both notations.** `::ffff:169.254.169.254` and
   `::ffff:a9fe:a9fe` are the same address; Node's URL parser rewrites one into
   the other. The guard decodes the embedded v4 from either form and re-checks
   it. This was caught by the redirect test, not by reading the code; it is
   called out because it is exactly the kind of bypass that ships.
4. **Connect to the addresses that were checked, not to the name.** Checking DNS
   and then calling `fetch()` resolves the host *twice*: an attacker who controls
   the authoritative server can answer public the first time and `127.0.0.1` the
   second, and the guard validates an address the socket never uses. The request
   now carries a `lookup` that returns only the already-validated addresses, so
   the connection cannot land anywhere the check did not clear. TLS still
   verifies against the hostname, so pinning the address does not weaken the
   certificate check.
5. **Reject HTTPS-to-HTTP downgrade before the next socket; re-validate every other redirect.** `redirect: 'manual'`; each hop runs the
   full check again. A public host that 302s to `169.254.169.254` gets nothing.
   Max 3 redirects. Request headers are **dropped on a cross-origin hop** so a
   redirect cannot forward an `authorization` header to a third party, and a
   `303` (or a `301`/`302` on a `POST`) becomes a bodyless `GET`, as a browser
   would do. URLs carrying inline credentials (`https://user:pass@host/`) are
   refused outright.
6. **Blocked ports** regardless of address: 22, 23, 25, 445, 3306, 5432, 6379,
   9200, 11211, 27017. `http` and `https` schemes only.
7. **Hard 8s timeout** via `AbortController`, covering DNS as well as the socket.
8. **512 KB response cap, enforced while streaming.** A `content-length` over the
   cap is refused without downloading; a lying `content-length` is caught when
   the stream passes the cap and the reader is cancelled.

Failure is a typed result (`blocked_ssrf`, `dns`, `tls`, `timeout`, `too_large`,
…), never an exception that a caller might swallow. A blocked fetch is recorded
as a failed probe with the reason; visible on the agent's profile.

**Not claimed:** this does not defend against a genuinely public endpoint that is
itself malicious in its *response*. That is handled downstream; responses are
parsed as data, size-capped, and never `eval`'d or used to build a shell command
or SQL. Agent output that fails schema validation is a failed probe, not a crash.

---

## 2. The signing boundary

Three signers, and nothing crosses between them:

| Signer | Holds | Signs | Never signs |
|---|---|---|---|
| **The buyer's browser wallet** | the buyer's key, in the extension | exactly one thing: the **charter grant** (allowlist of contracts + spend cap + expiry) | anything else, there is no "approve all", no session key handed to a server |
| **The operator key** (server-side) | in `/root/.marque/secrets.env`, `chmod 600`, outside the repo | receipt anchors and pre-outcome seals on MarqueRegistry, **BSC testnet only** | anything on mainnet, anything that moves buyer funds |
| **The proof-run deployer key** | never at rest, passed inline as `PROOF_PK=0x… node scripts/pancake-proof.mjs` for one run, then gone | the one-off mainnet rebalance sequence, under a $60 self-imposed charter scope | reused for anything else; it is not wired into any service |

The charter is enforced **before** a signature is requested, not audited after.
`packages/mandates` checks the intended call against `{allowlist, capUsd,
expiresAt}` and refuses to compose a transaction that a call to a non-allowlisted
contract, a spend over cap, or an action past expiry would produce. Revocation is
one transaction, immediate, on chain.

The operator key runs on testnet on purpose. Seals and anchors are a mechanism,
not a value transfer; the mechanism is identical on any EVM chain, and a testnet
seal costs nothing for a judge to reproduce. The one thing that had to be
mainnet; a rebalance with real money at risk; used the deployer key for a
single documented run (`docs/pancakeswap-proof.json`, `docs/DEVIATIONS.md` D9b).

---

## 3. Key handling

- **All secrets** live in `/root/.marque/secrets.env`, mode `600`, owned by the
  deploy user, **outside the git tree**. `.gitignore` covers `.env*`; a
  pre-existing `git secrets`-style grep runs in CI. No key, mnemonic or RPC
  token is in the repo or in any build artifact.
- **The operator keystore** is a Web3 Secret Storage V3 JSON, scrypt
  `N=131072`, decrypted at process start from a passphrase in `secrets.env`,
  held in memory only.
- **The deployer key** for the mainnet proof was passed as a process env var for
  the duration of one script invocation and never written to disk, never logged
  (the script redacts `PROOF_PK` from any error dump), never committed.
- **`BSC_ARCHIVE_RPC_URL`**; a QuickNode BSC archive endpoint, used only by the
  historical benchmark replay (`packages/ledger/src/runner.ts` →
  `archiveClient()`). The URL contains its own access token, so it is treated
  like a key: `secrets.env` only, never committed, never logged, never in a
  `NEXT_PUBLIC_*` var or any client bundle. Ordinary marketplace reads keep
  using the pooled public dataseeds; only a task that pins an out-of-window
  block touches the archive path.
- **Rotation:** the VPS was root-compromised in early Sep 2026 (see below).
  The entry route was not established: authentication logs from that time were
  not kept. Every key that touched the old host is considered burned and
  was regenerated on the rebuilt host: new operator wallet, new agent keystores,
  new RPC tokens. The old ERC-8004 registrations were re-done from the new keys
  (`docs/DEVIATIONS.md` D10.5C-05). The compromise post-mortem and the current
  hardening (fail2ban, ufw default-deny, key-only SSH since 27 November 2026, immutable
  `ld.so.preload`, a 20s watchdog service) are in `docs/RUNBOOK.md`.
  After the rebuild on 7 September, hostile code returned to the new server that evening and again on 8 and 9 September. It was removed, and a watchdog stopped later attempts; nothing has been seen since 9 September. SSH has been key-only since 27 November 2026.

---

## 4. What the LLM may do

One rule, stated three ways because it is the one that would matter to a review:

> **The LLM never signs and never prices.**

- The only model call on any path is **category classification** (DeepSeek):
  given an agent's metadata, which of four categories does it belong to. It runs
  in the `classify` worker, under a hard per-run USD cap, and its output is a
  category label and nothing else. It cannot cause a transaction, set a fee, or
  change a number a buyer sees as measured.
- **MCS** (the conformance standard) is deterministic arithmetic. It checks
  facts and compliance with a *supplied* policy; did the agent's numbers
  survive recomputation, did it stay inside the constraints it was given. No
  model is in that loop. Judgement about whether an agent is *good* goes in the
  Ledger, which is **blind-graded by a human against a rubric registered before
  the task was run**; not by a model.
- Agent responses are parsed as structured data against a schema. They are never
  interpolated into a prompt that then drives an action, never used to build a
  query or a command.

---

## 5. Web surface

- **CSP** with `frame-ancestors 'none'`, `object-src 'none'`,
  `upgrade-insecure-requests`; `connect-src` is an explicit allowlist (self, the
  named BSC RPC hosts, WalletConnect). **`'unsafe-eval'` has been dropped from
  `script-src`**; nothing in the production bundle needs it, and leaving it in
  hands an injected string a way to become code. `script-src`/`style-src` still
  carry `'unsafe-inline'`, a known Next.js App Router limitation that a nonce
  would close; not yet done, and tracked rather than glossed.
- **HSTS**, `Cross-Origin-Opener-Policy`, a tightened `Permissions-Policy`.
- **Rate limiting** on `/api/v1/*` and the write endpoints.
- `/api/v1/events` (anonymous telemetry) is **name-allowlisted**, drops any meta
  key outside a fixed set, caps string and number values, and always returns 204
; it cannot be used to store arbitrary data or to probe for what exists.
- No user accounts, no sessions, no cookies with meaning. The only state a buyer
  has is on chain.

---

## 5a. Host hardening (3 November 2026)

A review of the server after disk and restart alerts found ordinary internet background noise, not a targeted attack.

**What the review found:**

- **Web traffic.** About 39,000 requests in 15 hours, most of them Marque's own health checks and workers. 343 automated probes for `/.env`, `/.git/config`, `/wp-admin` and PHP files all received 404 or 400; none reached anything. Zero server errors appeared in the alert window.
- **SSH.** 7,439 failed password guesses in the current log. fail2ban had banned 2,943 addresses in total, 106 at the time of the review.

**The firewall** (ufw, default deny) admits only 22, 80 and 443.

**Changes made:**

- **Scanner probes are refused at the edge.** Paths for secrets and other software stacks (`/.env`, `/.git`, `*.php`, `/wp-*` and similar) are answered with 404 by Caddy, never rendered by Next.js. `/.well-known` is untouched.
- **fail2ban is stricter.** It bans for 24 hours after 3 failures, and a `recidive` jail bans an address that is banned three times in a day for 7 days, on every port.
- **SSH allows fewer attempts.** `MaxAuthTries 3`, `LoginGraceTime 20`, a `MaxStartups` throttle and no X11 forwarding (`/etc/ssh/sshd_config.d/40-marque-hardening.conf`). Password login still remained on 23 November; since 27 November 2026 SSH accepts keys only.
- **The unused printing service (CUPS, a snap) is stopped and disabled.**
- **Web workers have more room.** The memory cap is 1200M, up from 800M, which ends the hourly restarts that showed up as timeouts and restart-loop alerts.

## Reporting

Security contact: security@marque.trade (also in `/.well-known/security.txt`); legal notices: legal@marque.trade. First-party observations (probe
history, conformance results, run artifacts, seals) are **append-only by
policy**; there is no code path that deletes one, which also means an attacker
who got write access could not quietly rewrite a track record without it showing
in the anchor chain.

---

## 6. Dependency posture

Audited 9 September 2026 (`pnpm audit --prod`), recorded rather than summarised
away.

**Patched.** Next.js was pinned at `15.1.3`, which predates the August 2026
security release. Production runs **15.5.25** (React 19.2.6) as of 9 September
2026: full test suite green, lint clean, and `scripts/verify-candidate.mjs`
green on the candidate before cutover and again on production after; 27
route/width combinations with no console error, no CSP refusal and no real
horizontal scroll, plus the wallet modal opening under the tightened
`script-src`.

The build was verified *ahead* of the cutover rather than during it.
`scripts/build-web.sh` with `MARQUE_BUILD_DIR` builds a candidate into its own
directory, so the running server's static assets are never removed underneath
it; the candidate is then exercised on an alternate port against the live
database and swapped into place by rename. The previous build is kept at
`apps/web/.next/standalone-prev`, so a rollback is two renames and a restart.

**Present and not patched, with the reasoning stated:**

- **`drizzle-orm` <0.45.2; SQL injection via improperly escaped identifiers
  (high).** Marque is on `0.38.x`. The advisory concerns *identifiers*; table
  and column names interpolated into SQL. Marque never builds an identifier from
  input: there is no `sql.identifier` call anywhere in the tree, and the single
  `sql.raw` call site (`packages/probe/src/worker.ts`) interpolates a `case`
  expression generated from a hard-coded constant array, with no request data on
  the path. Every other query parameterises its values. The upgrade crosses seven
  minor versions of the data layer that every worker and page depends on, so it
  is **deliberately deferred past the judging window** rather than taken
  unverified. Exposure is believed nil; that belief is the reason, and it is
  written down so it can be checked rather than trusted.
- **`postcss`, `ws`, `uuid`, `axios` (moderate/high).** Build-time tooling and
  transitive wallet-library dependencies, not code paths that serve a request.
  Tracked for the same post-window upgrade.

The audit JSON behind this section is regenerable with
`pnpm audit --prod --json`; nothing here is a summary of a summary.

## Altana SDK client options (21 Dec 2026)

`@altananetwork/sdk` is pinned to 1.2.0. From 1.0 the SDK, by default, sends a separate transaction after a wallet's
first admin action that registers the wallet in the ERC-8004 registry as "Altana Agent", and appends a public
attribution tag (ERC-8021) to every `execute` calldata. Marque turns both off on every client
(`agentIdentity: false`, `attribution: false`; `ALTANA_CLIENT_SAFETY` in `apps/worker/src/charters/sessions.ts`), so a
key pass never creates a second identity for an agent (invariant 18) and a Charter receives exactly the `act()` bytes
that were simulated. `altana-client.test.ts` fails if any Altana client in `apps/` or `packages/` omits them, and
`v2/grant-scope.test.ts` pins a grant to `act()` on its own Charter with the native fee cap.

## Charter scope allowlist and key-pass outcome (22 Dec 2026)

`CHARTERS_ACT_ONLY` names the only Charters a process may grant a session for, revoke, or act on
(`apps/worker/src/charters/act-allowlist.ts`): `none` for indexing and read-only previews, or a comma list of Charter
addresses. `charters-keys` refuses to start without it, and so does the Charters worker whenever any acting path
(Altana, backup, Sluicegate's direct sends) is on; an index-only worker (every path off, as on the web server) needs
none. The grant and revoke queues filter in SQL, so the key-free pending check and the pass agree; both watch loops
still read and sample every Charter but never choose a path for one outside the list. An empty or unreadable value
stops the process (fail closed). A `charters-keys` pass now exits 2 unless every grant and revoke it attempted is
verified on KeyStore (a revoke whose key is still valid counts as failed), so a service PASS can no longer hide a failed
grant, as it did on 11 Dec. Tests: `act-allowlist.test.ts`, `v2/allowlist-watch.test.ts`.

**Key-free catch-up (22 Dec 2026).** `charters.ts --index-only` indexes chain 97 (v1 and v2) and writes its status,
and nothing else. It refuses to start unless each pin is set explicitly (`charters/index-only.ts`): `CHARTERS_CHAINS=97`,
`CHARTERS_V2=1`, `CHARTERS_ALTANA=0`, `CHARTERS_BACKUP=0`, `CHARTERS_V2_KINDS=none`, `CHARTERS_ACT_ONLY=none`,
`CHARTERS_KEYS_IN_WORKER=0`, and it refuses a session master in its environment. Its database credential must be
supplied in its own environment (`CHARTERS_DATABASE_URL`); it never opens `charters.env`, because that file also holds
the master. It never reads the master or any keystore, and runs no watch pass, so a catch-up after the long pause cannot
reach an acting path even by a wrong default. Before this, an index-only worker still read the master whenever it was in
`charters.env`. Test: `charters-index-only.test.ts` (mutation-checked: reading the master, opening `charters.env`, a
missing database credential or running a watch pass fails it).

**Only the keys the work needs; an idle pass is not a grant (22 Dec 2026).** `charters-keys` unlocks and registers with
the relay only the admin keys its own queues need, read key-free first (`pending.ts` `agentsNeeded`): the watcher
(Keel) only for v1 work, and for v2 each queued row's kind agent. A Range-only pass (`CHARTERS_ACT_ONLY` naming the
Range Keeper) unlocks Bound and nothing else; its relay client is session-only, so no watcher wallet is created. A v2
row armed between the read and the pass, for an agent the pass did not unlock, waits for the next pass instead of being
recorded as needing no session. Every pass, idle included, logs one `keys_outcome` line with the granted Charters.
With `CHARTERS_KEYS_EXPECT=grant` the exit status is 0 only when the pass granted exactly the allowlisted Charters and
KeyStore shows each key; an idle pass, a dry run, a pass that granted nothing or something else exits 3; a failure
exits 2. `--dry-run` is key-free and relay-free: it reads the same queues and the same on-chain testnet check and
unlocks no keystore, creates no relay client or wallet, and writes nothing. Expected-grant mode decides from the
key-free read, before any key, relay call or write, that the pass is only a first grant of exactly the allowlisted
Charters on chain 97 (no v1 work, no revocation, no retry of an earlier attempt, every Charter wanting a session), and
refuses otherwise with exit 3. Its grants make no fallback registration and no retry: an unverified, mismatched or
ambiguous relay answer holds the row (status `held`, never picked up by a grant queue), recording the key id derived
from the master. Every grant, in any mode, must register the session key derived for that Charter; a held key is
revoked by its derived public key when its Charter ends. Tests: `charters-keys.test.ts`, `pending.test.ts`,
`v2/keys-defer.test.ts`, `v2/keys-strict.test.ts`, `v2/grant-scope.test.ts`, `act-allowlist.test.ts`.

**Relay answers are checked before an admin key signs; the 11 Dec executors are quarantined (31 Dec 2026).** On
Server 02's testnet signing scope, `charters-keys` and `charters-revoke` install `charters/relay-guard.ts` before any
admin key is unlocked. It wraps every request to the chain 97 relay: read methods pass; every prepare answer
(`wallet_prepareCalls`, `wallet_prepareUpgradeAccount`) is decoded and checked against what the caller asked for
before the SDK may sign its digest, and every submission is accepted only when the digests recomputed from what is
being sent are ones the guard accepted, once each; any other method is refused. A grant answer must hold, for this
Charter only: one `authorize` of the session key derived for it, one `setCanExecute` for the Charter's `act()` (plus the
orchestrator permission the SDK adds), spend limits at or under the fee cap, one KeyStore registration of that key
with the Charter's expiry and a fee of at most 0.002 tBNB; chain 97, the pinned orchestrator, account implementation,
KeyStore and KeyStoreController (`ALTANA_97`), no multichain nonce, an expiry within 30 minutes, the account as payer in
native tBNB with a fee of at most 0.003, no fund transfer, settler or funder, and the digest recomputed from the
pinned EIP-712 types (their typehashes are tested against the deployed orchestrator). A wallet set-up answer must be
exactly the EIP-7702 authorization (chain 97 only, never chain 0; the pinned proxy; the account's current nonce) and
the set-up pre-call, both digests recomputed. A revocation answer may only revoke that session key. Anything else is
refused before signing. `CHARTERS_KEYS_EXPECT=relay-check` asks the relay for each allowlisted Charter's grant with
the guard inspecting it, then refuses it: nothing is granted or recorded, and the exit status is 0 only when every
answer passed. It does sign the verified wallet set-up, which sends no transaction. The 11 Dec testnet executors
(Keel, Lattice and the first Range executor) are quarantined: `keyDirFor` refuses their key folders on Server 02. Each
agent there has a new key in a new folder: Range `bound-executor-2` (`NEW_TESTNET_RANGE_EXECUTOR`; scoped execution
refuses to start while it is unset), the Loan Guard watcher `keel-watcher-2` and the Grid Band executor
`lattice-executor-2` (`NEW_TESTNET_LOAN_WATCHER`, `NEW_TESTNET_GRID_EXECUTOR`). Until a new key's address is set, its
folder is never opened and its agent's work is deferred and logged as `keys_deferred_agents`. Tests: `relay-guard.test.ts`,
`charters-keys.test.ts`, `charters-revoke.test.ts`, `signing-scope.test.ts`, `v2/v2.test.ts`.

**Chain 97 history the public nodes refuse (31 Dec 2026).** Public testnet nodes refuse an eth_getLogs range holding a
block whose receipts they pruned, and refuse all old state. With `CHARTERS_ARCHIVE_RPC_97` set (Server 02's own testnet
endpoint, which serves that history in log ranges of at most 5 blocks), both indexers read logs from the public node
as before and split a refused range until each refused block stands alone (`charters/history.ts`). A refused block is
read from the archive endpoint and from the BNB dataseeds' receipts (block receipts, or one receipt per transaction of
the header), and accepted only when both give exactly the same logs, every log names the public header's block hash,
and the receipts cover every transaction of the block; otherwise the pass throws and the cursor does not move. A
refusal is split at once; any other error is retried at most three times and then thrown. The v2 indexer reads a new
Charter's four immutable base facts from the archive endpoint at its creation block. Only chain 97 and only with the
setting; mainnet and the web server's worker (no such setting) keep their paths. Trust left: two independent providers
must agree on each refused block; the receipts root is not recomputed. The archive URL holds the provider's key, and
viem writes the request URL into its error messages, which the worker copies to its status file and log: every error
from the archive transport is therefore replaced by one naming only the HTTP status, RPC code or error class
(`hiddenUrl`), with the original dropped. Tests: `history.test.ts` (the 18 measured holes, disagreement, incomplete
receipts, wrong block hash, missing archive, transient errors, no archive URL in any error, mutation-checked).

**Early revocation of one session (22 Dec 2026).** `charters-revoke.ts --charter <address> [--dry-run]` revokes one v2
Charter's agent session before the Charter ends or expires (`charters/revoke-one.ts`). It requires `CHARTERS_ACT_ONLY`
to name exactly that Charter, runs on chain 97 only, and refuses before unlocking anything unless that Charter's
session row is v2, its kind and agent agree, it holds a key id, and its wallet is the configured agent executor. It
unlocks only that one agent key (Bound for a Range Keeper), creates no watcher wallet, never calls the Charter (no
`end()` or `act()`), and writes only that Charter's row. Success is KeyStore's `isValidKey` reading false, never the
relay's answer; the row is then `revoked`, which the grant queue never picks up again by itself. Before anything is
sent it derives the session key again from the master for that exact Charter and refuses unless it equals the
recorded key id, the recorded public key and the stored session's key; it then revokes by that derived public key,
so an ambiguous grant (held, failed or granting, with no stored session) can still be revoked. A key KeyStore already
shows invalid is reported as that and nothing is sent. Exit 0 revoked by this run, 3 already invalid, 5 dry run found
a valid key, 2 sent but still valid, 4 refused. Test: `charters/revoke-one.test.ts` (mutation-checked).

**One-action containment (22 Dec 2026).** A time window (grant, allow 30 minutes, revoke) does not bound a Charter to
one action: a second pass, a backup superseding a slow agent, a late receipt or a restart can each act again inside it.
`CHARTERS_ACT_ONCE=<Charter>@<actions before>@<since>` (`charters/act-once.ts`) allows at most one attempt on that
Charter, ever, through two persistent stops. First, the claim: one transaction that takes a per-Charter advisory lock
and inserts the attempt only if no attempt on that Charter was prepared since `<since>`, in any status (failed,
dropped, superseded and never-sent attempts count, since any may have been broadcast). The lock matters: a check inside
a lone INSERT uses a snapshot taken when that statement began, so a first attempt that is inserted, committed and
closed while a second worker's INSERT runs is invisible to it, and the open-attempt index no longer stops it (the
integration test reproduces this). Second, before every attempt the Charter's own `actions()` counter must still equal
`<actions before>`, so an action that landed late, by any sender, ends the budget even if the row was lost. A budget
starting in the future is refused. It runs on chain 97 only, with `CHARTERS_V2_KINDS` set to exactly one of `loan`, `grid` or
`range` (never `yield`; since 31 Dec 2026, so each replacement Charter gets its own single-Charter run), on a Charter
whose `kind()` on chain equals that kind's constant, and `CHARTERS_ACT_ONLY` naming exactly that Charter; under it a backup never supersedes, any
other Charter is refused and the v1 watch never acts. A restart re-reads both stops. Tests: `v2/act-once-watch.test.ts`
(duplicate, delayed receipt, restart, failed send, chain count, scope, future start, the same budget for Loan Guard
and Grid Band; mutation-checked) and
`act-once.integration.test.ts` (real PostgreSQL: one attempt after each closing status; a first attempt closing before
the second worker's claim completes; fifty concurrent claimers closing at once; the unlocked race shown).

**Secret-free dry runs; an ambiguous grant stays held; one claim per grant (22 Dec 2026, orchestrator item 4).**
- **Dry runs read no secret and write nothing.** `charters-keys --dry-run` and `charters-revoke --dry-run`:
  - take their database credential from their own environment and never open `charters.env`, which also holds the master;
  - refuse a session master in their environment, and never read the master or a keystore;
  - write nothing, idle passes included (no `keys-status.json`).
  A real key pass reads the master only after the key-free read, the expected-grant preflight and the dry-run branch, and only when there is work.
- **An unverified grant is held, in every mode.** A grant that KeyStore does not confirm for the key derived for that Charter is held, not failed. That covers a relay call that threw, a key not shown after the fallback, and a mismatched key. Before granting, KeyStore is read for the derived key; a key already shown is held, never granted again.
- **A held row leaves `held` only on proof.** That proof is KeyStore showing the key, and the key is then revoked. A reading that shows it invalid is not proof that a pending relay request cannot still register it, so the row stays held and is read again on later passes. `charters-revoke` reports such a case as `held_unresolved` (exit 6), sends nothing and keeps the row's status.
- **A failed v2 grant is never retried on its own.** It re-enters the grant queue, or the expected-grant preflight, only through a reconciliation record written by `charters-reconcile.ts` (`charters/reconcile.ts`). The record is:
  - created once, never overwritten (O_EXCL), mode 600, in the Charters folder's `reconciliations/`;
  - a full snapshot of the row at its exact `updated_at`, to the microsecond;
  - Altana's confirmation that the earlier request is final;
  - a KeyStore reading of any recorded key id.
  The tool is secret-free and changes no database row. The procedure is in `docs/operations/CHARTERS_RANGE_RECONCILIATION.md`.
- **One claim per grant.** A grant claims its row with one atomic statement (`claimV2Grant`): a new row, or a failed row reconciled at exactly its current `updated_at`, which the claim moves, so a record allows one attempt. Concurrent passes on any host cannot both reach the relay for one Charter, and held, granting and registered rows are never claimed.
- **v1 is unchanged.** v1 sessions (`sessions.ts`) keep their old retry; every v1 guard has expired.
- **Tests:**
  - `charters-keys.test.ts`: reads of `charters.env` and file writes recorded; idle dry run.
  - `v2/keys-strict.test.ts`;
  - `charters/revoke-one.test.ts`;
  - `charters/reconcile.test.ts`;
  - `v2/grant-claim.integration.test.ts`: real PostgreSQL, 30 concurrent claims on a new row and on a reconciled row; stale, missing and held cases.
  Mutation-checked: removing the claim condition, the idle dry-run guard or the held rule fails them.

**The operator lock across the whole grant procedure (23 Dec 2026, orchestrator item 5).** The per-row claim stops two passes from granting one Charter. This lock stops two operator procedures from overlapping at all. Code: `charters/operator-lock.ts`.
- **What it covers.** A real `charters-keys` pass takes the lock before it reads any reconciliation record or queue, and holds it to its last status write. That span covers:
  - the expected-grant preflight;
  - unlocking the agent keystores;
  - creating the relay wallets;
  - each claim;
  - every relay submission (grant, fallback registration, revocation);
  - the KeyStore checks.

  `charters-reconcile --write` takes the same lock before it reads the key row and holds it until its record is written. A record therefore cannot appear in the middle of a pass. `charters-revoke` (early revocation of one session) takes it too, before it reads the row (see below). A dry run or a preview takes no lock and writes nothing.
- **Busy means nothing happens.** A procedure that finds the lock held reads, unlocks, creates and sends nothing. It reports who holds the lock (application name, process id and start time, never query text) and exits 4.
- **The mechanism.** The lock is a PostgreSQL session advisory lock in the Charters database, the same database each grant claims its row in.
  - It lives on a client of its own with exactly one connection. A connection borrowed from the pool was tried first: once its backend was killed, a query on it hung instead of failing, and the integration test caught this.
  - When the process dies, PostgreSQL drops the lock, so a lock is never left stale.
  - Before each claim and each relay call, and in a heartbeat every 5 s, the holder checks (within 5 s) that its own connection still holds the lock. A check that fails, times out, or runs on a new connection marks the lock lost for good. Nothing further is sent, and the pass exits non-zero.
  - Scope: the lock covers procedures that use the same Charters database. Agent keys exist only on the signing host, so every grant procedure runs there against one database.
- **Lost between the claim and the relay call.** If the lock is lost after a claim but before any relay call, the row is marked `failed` with "no request sent". It is not retried without a reconciliation record.
- **Restart, within the authorized scope only.** A new holder first marks `held` every v2 row still in `granting` whose Charter is in its own `CHARTERS_ACT_ONLY` list. Under the lock, such a row can only come from a pass that ended between its claim and its result (killed, crashed, or lost the lock), so its relay request may still land. Like any held row, it is never granted again and stays revocable through its derived key. A `granting` row of a Charter outside the list is never modified: it is only counted and logged (`keys_interrupted_outside_scope`). `CHARTERS_ACT_ONLY=none` holds nothing. No row in any other state is touched, so the 11 Dec failed record stays as it was.
- **Fenced results (23 Dec 2026 review).** A process can lose the lock while a relay request is in flight, and a new holder may then hold its row. So:
  - each claim (v2 and v1) answers with its own stamp, the row's new `updated_at` to the microsecond;
  - each revocation first marks its row `revoking` only from the exact state its queue read, and that mark has its own stamp;
  - every later write of that grant or revocation (result, ambiguous hold, error, "no request sent") names the status and stamp. If the row has moved on, the write changes nothing. A stale process therefore never overwrites a newer held, revoked or reconciled state;
  - what it could not record is logged (`v2_session_result_not_recorded`: transaction hash, key id, whether KeyStore showed it; never a key) and reported as a failed step, never as a grant.
- **Termination.** The first SIGTERM or SIGINT lets the current step finish. After that the pass claims nothing new and sends nothing new, reports the stop, releases the lock and exits 2. A second signal exits at once. Right before each relay request (each relay wallet registration, grant, fallback registration and revocation, in v2, v1 and `charters-revoke`), `maySend` re-checks the lock and then the stop flag, with nothing awaited between that answer and the call. A stop that arrives while the lock check is in flight is therefore seen, and the submission is not made. A grant claimed but not sent for that reason is recorded `failed` with "a stop was requested before the relay was called: no request sent".
- **Standalone revocation is inside the lock (changed 23 Dec 2026).** Until this review `charters-revoke` did not wait for the lock, so that containment would work while a grant pass hung. It now holds the lock like every other procedure that can reach the relay:
  - a real run takes it before it reads the row, holds interrupted grants of its one Charter, and releases it at the end;
  - busy: nothing read or sent, exit 4. A lost lock, a stop before the send, or a row that changed meanwhile exits 2 with nothing overwritten;
  - `revokeOne` refuses a real run without the lock;
  - a failed, held or granting row that is revoked keeps its own status and error in the row's text ("the row was failed: ..."), so a historical failed record is never lost to a revocation.

  Containment while a grant pass hangs (accepted by the orchestrator, 26 Dec 2026): stop that pass first (SIGTERM, then a second signal or a kill) and confirm its process has ended. PostgreSQL frees the lock the moment it does, and the revocation can then run under the lock. Ending the process never cancels a relay request it already submitted: such a request may still land, so its row stays `granting` or `held` (the restarted holder marks it `held`), it is never granted again, and KeyStore decides whether its key is live.
- **Relay wallet registration (26 Dec 2026).** `createWallet` registers an agent account with the chain's relay (counterfactual, no transaction), so it is a relay request like the others. In `charters-keys` (agent wallets), in `revokeOne` and in `altanaFor` (the watcher wallet), `maySend` runs right before it: a stop that arrives during that check means no registration, no grant and no revocation, and a lost lock means the same. `altanaFor` refuses to register the watcher wallet without the lock; a session-only client (no watcher key) registers nothing. The long-running worker's client is always session-only.
- **Legacy session paths.** The v1 (Keel) session pass (`sessionsOnce`) runs only under the lock: it refuses a real pass without it, re-checks it before each claim and relay call, and uses the same fenced writes. Its queues, claim and writes name `version = 1`, so it can never take, change or revoke a v2 row such as a Range Keeper's. `CHARTERS_KEYS_IN_WORKER=1` is refused in the long-running worker outside a dry run, because that worker never holds the lock.
- **Tests:**
  - `charters/operator-lock.integration.test.ts` (real PostgreSQL, child processes killed with SIGKILL and SIGTERM):
    - exclusive, and free again once released;
    - 20 concurrent procedures, exactly one holder;
    - refused while another process holds the lock, free once that process is killed;
    - a cut connection detected by heartbeat and before the next relay step, and never regained;
    - a grant killed between claim and result is held by the restarted pass and never regranted, with the 11 Dec record unchanged;
    - an ambiguous relay answer followed by a restart is sent once only;
    - SIGTERM finishes the current step and starts no further step;
    - restart recovery holds only Charters in its own scope, and counts others without changing them;
    - the lock lost after a relay request started and before its result: a new holder holds the row, and the stale result is never written over it (the 11 Dec record unchanged);
    - a newer state recorded while a stale request was in flight is never overwritten, by a result or by an error;
    - a stop arriving while a real lock check is in flight: the next relay submission is not made.
  - `v2/grant-claim.integration.test.ts`: the stamp a claim answers with is exactly the claimed row's `updated_at`.
  - `v2/keys-lock.test.ts`: where a grant pass checks the lock, and what it writes and sends when the lock is lost at the claim, before the relay call or before a fallback registration, or when a stop arrives (before the claim, or during the check before the relay call, a fallback registration or a revocation); a result whose row moved on is not written.
  - `charters/sessions-lock.test.ts`: the v1 pass refuses to run without the lock, reads and writes only v1 rows, honours a stop during a lock check, and never writes a result over a row that moved on.
  - `charters/revoke-one.test.ts` and `charters-revoke.test.ts`: early revocation refused without the lock, takes it before it reads the row, exits 4 when busy, sends nothing on a stop during the check (before the wallet registration or the revocation), a lost lock before the wallet registration, or when the row changed, and keeps a failed row's own record in its text.
  - `charters-keys.test.ts`: the order of a pass under the lock (lock, interrupted rows held, queues, keys, wallets, pass, release); busy (exit 4, nothing read); dry run (no lock); stop; a stop during the check before the wallet registration (no wallet, no pass, exit 2); the relay client built with the lock; lost.
  - `charters/wallet-lock.test.ts`: the watcher wallet is registered only with the lock held, checked right before; refused without the lock; not made on a stop during the check or a lost lock; a session-only client contacts no relay.
  - `charters/reconcile.test.ts`: `--write` refused without the lock, and no record written once the lock is lost.
