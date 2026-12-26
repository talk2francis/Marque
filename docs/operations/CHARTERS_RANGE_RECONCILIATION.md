# Range Keeper: reconciling the 11 Dec failed grant (prepared 22 Dec 2026, not run)

## Status
Prepared only. Do not run until the orchestrator has authorized this procedure, and one of these two kinds of evidence exists (never both, and never one dressed as the other):
- Altana has confirmed in writing that the 11 Dec grant request for the Range Keeper `0x7D18…Ed57` (chain 97) is final, meaning it was refused in the relay's simulation (code 300) and can never register a key; or
- a **protocol proof** (added 26 Dec 2026), which the command reads itself at the moment it records (below).

All Charters stay suspended. Nothing here grants, revokes or sends a transaction.

## Why
The 11 Dec key pass left the Range Keeper's key row in status `failed`. Expected-grant mode
(`CHARTERS_KEYS_EXPECT=grant`) refuses any Charter that already has a key row. KeyStore showing the key invalid today
does not prove that a relay request from that attempt cannot still register it, so the row is never retried on its
own and is never deleted or reset to get past the refusal.

## What the record is
`charters-reconcile.ts` writes one record file to `<Charters folder>/reconciliations/`. The file is created once and
never overwritten (O_EXCL), with mode 600. It holds:
- a full snapshot of the row as it stands: every column except the session object, and the `updated_at` to the microsecond;
- Altana's confirmation, or the protocol proof;
- a KeyStore reading of any recorded key id, with its block.

The command:
- is secret-free: no master, no keystore, and it never opens `charters.env`. With `--protocol-proof` it asks the
  Altana testnet relay only its read methods, and nothing it asks is signed;
- changes no database row.

## The protocol proof (`--protocol-proof`)
Revised 26 Dec 2026 after the orchestrator's review: it fails closed. Code: `apps/worker/src/charters/protocol-proof.ts`.
Nothing in it is typed in. If any answer is unavailable, partial or malformed, the command refuses (exit 4). Nothing
missing is ever read as "nothing there".

Two different things were signed on 11 Dec, and the proof treats them separately:
- **The wallet set-up.** An EIP-7702 authorization, plus a pre-call registering the wallet's own admin key.
  - The authorization holds a chain id and the wallet's transaction nonce, and has no deadline. The pre-call has no
    expiry either (porto 0.2.37).
  - The relay may keep it. It can be applied wherever the wallet's nonce still equals its nonce.
  - Chain id 0 means any chain.
- **The grant requests (intents).** Each holds chain 97 typed data, the account's intent nonce and a deadline in seconds.
  The orchestrator contract checks the deadline against the block's time.

What it reads:
- **The chain.** Bound on chain 97 at one pinned block, three blocks behind the head. Two RPCs on different hosts each
  read it with no fallback, and they must agree on the block's hash and time, Bound's nonce and pending nonce, its
  code and its KeyStore keys.
- **The relay** (`https://testnet-relay.altana.network`, the SDK's own), through its read methods only:
  - the request history, oldest first from index 0 in one page of 100, plus a read after the last entry. It must be
    shown complete: not a full page, nothing after it, indexes in order, no repeats;
  - each request's own status (`wallet_getCallsStatus`). A failed lookup, or a status that disagrees with the history,
    refuses: it never falls back to the history;
  - the kept authorization (`wallet_getAuthorization`). The SDK's schema has a success answer only. An error or a
    malformed answer is therefore recorded as *unknown*, and refuses.

It records only when every one of these holds:
- the failed row's own error is the relay's code 300. Both installed SDKs (0.9.0 and 1.2.0) define it as rejected
  before inclusion, never broadcast. Code 400 is not accepted: 1.2.0 defines it as reverted on chain;
- this row's own attempt is in the history: a request with status 300, signed for this Charter's `act()` (the
  Charter's address and the `act()` selector in its execution data), timed from one hour before the failed row to
  five minutes after it. An unrelated earlier 300 does not count;
- every request in the history is final (300 to 699), so none is in flight or confirmed. In each signed request:
  - it is for chain 97 and for Bound, and its nonce is not cross-chain (no `0xc1d0` sequence);
  - it has a deadline in seconds that the pinned block's own time has passed;
- Bound has no code, no KeyStore key, and the same latest and pending nonce;
- the kept set-up is known, delegates to the Altana proxy `0x4f4d…c3d6` on chain id 0 or 97, and cannot be applied
  on chain 97 at the pinned block: Bound's nonce is past its nonce. While Bound's nonce still equals it, the proof
  is refused;
- the host clock and the pinned block's time agree to within ten minutes, and the readings are at most ten minutes
  older than the record.

What it cannot establish is kept in the record's `unknowns`, and a record that drops one is refused:
- a chain id 0 authorization can still be applied on other chains;
- the set-up call's contents are not decoded.

Only a sha256 of the relay's answers is kept, never a signature. An empty request history is refused: without a
request, the failed attempt cannot be matched and no deadline can be shown. The old server read exactly that for
Lattice on 11 Dec, so a refusal is the expected result unless the relay shows more.

Before a key pass may claim the row, it reads the proof again, fresh, under the operator lock. A record whose fresh
proof fails reconciles nothing in that pass, and the record file is kept. One that holds counts for ten minutes;
past that the claim does not take the row.

With the record present, exactly one expected-grant pass may claim the row. The claim is atomic and moves the row's `updated_at`, so the same record can never allow a second attempt. The row's earlier state stays in the record and in the evidence store.

## Steps (Server 02, Francis runs each; each line starts `cd /`)
1. **Preview.** This reads only; expected exit 5. It prints the row snapshot as it would be recorded. Use a database credential file of its own, not `charters.env`. The command is
   `CHARTERS_CHAINS=97 CHARTERS_ACT_ONLY=0x7D1817bd605CFd4c51a943D2fe8E72c38600Ed57 node --import tsx src/charters-reconcile.ts --charter 0x7D1817bd605CFd4c51a943D2fe8E72c38600Ed57`.
   It refuses (exit 4) if any of these hold:
   - the row is not `failed`, or is not owned by Bound;
   - a recorded key id reads valid on KeyStore;
   - the Charter is not a final, live Range Keeper;
   - a master is in the environment.
2. **Record.** The same command with `--altana-confirmation "<who at Altana, date, what they confirmed>" --write`, or with `--protocol-proof --write`. A preview with `--protocol-proof` and no `--write` lists anything missing (`proofProblems`). Expected exit 0. It prints the record's path and sha256. It holds the operator lock (`charters/operator-lock.ts`) from before it reads the key row until the record is written. If a key pass or another procedure holds the lock, it reads and writes nothing and exits 4: wait until that procedure has ended, then run it again.
3. **Evidence.** Send the record, its sha256 and the preview output to the evidence store through a `notes/` PR. The old-server Claude files it.
4. **Secret-free check.** Run `charters-keys --dry-run` with `CHARTERS_KEYS_EXPECT=grant` and `CHARTERS_ACT_ONLY` naming the Range Keeper. Expected:
   - `keys_reconciled` lists the record;
   - `keys_preview` shows that Range Keeper alone as "would grant";
   - exit 3, because a dry run never reads as a grant;
   - no keystore unlocked, no file written.
5. **The grant itself** is a separate, authorized step, and stays out of this procedure.

## Undo
Nothing is changed in the database. The record file can be set aside (moved, never edited) only with Francis's yes. Moving it makes the failed row ineligible again.
