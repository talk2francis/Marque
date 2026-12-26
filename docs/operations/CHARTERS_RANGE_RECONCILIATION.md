# Range Keeper: reconciling the 11 Dec failed grant (prepared 22 Dec 2026, not run)

## Status
Prepared only. Do not run until:
- Altana has confirmed in writing that the 11 Dec grant request for the Range Keeper `0x7D18…Ed57` (chain 97) is final, meaning it was refused in the relay's simulation (code 300) and can never register a key;
- the orchestrator has authorized this procedure.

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
- Altana's confirmation;
- a KeyStore reading of any recorded key id, with its block.

The command:
- is secret-free: no master, no keystore, no relay, and it never opens `charters.env`;
- changes no database row.

With the record present, exactly one expected-grant pass may claim the row. The claim is atomic and moves the row's `updated_at`, so the same record can never allow a second attempt. The row's earlier state stays in the record and in the evidence store.

## Steps (Server 02, Francis runs each; each line starts `cd /`)
1. **Preview.** This reads only; expected exit 5. It prints the row snapshot as it would be recorded. Use a database credential file of its own, not `charters.env`. The command is
   `CHARTERS_CHAINS=97 CHARTERS_ACT_ONLY=0x7D1817bd605CFd4c51a943D2fe8E72c38600Ed57 node --import tsx src/charters-reconcile.ts --charter 0x7D1817bd605CFd4c51a943D2fe8E72c38600Ed57`.
   It refuses (exit 4) if any of these hold:
   - the row is not `failed`, or is not owned by Bound;
   - a recorded key id reads valid on KeyStore;
   - the Charter is not a final, live Range Keeper;
   - a master is in the environment.
2. **Record.** The same command with `--altana-confirmation "<who at Altana, date, what they confirmed>" --write`. Expected exit 0. It prints the record's path and sha256. It holds the operator lock (`charters/operator-lock.ts`) from before it reads the key row until the record is written. If a key pass or another procedure holds the lock, it reads and writes nothing and exits 4: wait until that procedure has ended, then run it again.
3. **Evidence.** Send the record, its sha256 and the preview output to the evidence store through a `notes/` PR. The old-server Claude files it.
4. **Secret-free check.** Run `charters-keys --dry-run` with `CHARTERS_KEYS_EXPECT=grant` and `CHARTERS_ACT_ONLY` naming the Range Keeper. Expected:
   - `keys_reconciled` lists the record;
   - `keys_preview` shows that Range Keeper alone as "would grant";
   - exit 3, because a dry run never reads as a grant;
   - no keystore unlocked, no file written.
5. **The grant itself** is a separate, authorized step, and stays out of this procedure.

## Undo
Nothing is changed in the database. The record file can be set aside (moved, never edited) only with Francis's yes. Moving it makes the failed row ineligible again.
