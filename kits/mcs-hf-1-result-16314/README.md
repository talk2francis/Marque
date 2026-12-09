# Reproducibility kit: MCS-HF-1, result 16314

One stored Marque conformance result that anyone can check without Marque's servers or database:
Marque's Keel agent (agent 341556 on BSC) answering the health-factor test MCS-HF-1 for a Venus borrower at BSC block
137,201,787 on 3 December 2026. Recorded verdict: pass.

## What is here
- `bundle.json`: the portable record (`marque.warrant.v1`): the frozen test case (subject, policy, block, task text,
  ground truth and its digest) and the stored result (request, the agent's answer, digests, diffs, time).
- `expected.json`: every digest the checks below must reproduce.
- `verify.mts`: the checker. It uses the MCS code in this repository at this commit (`packages/conformance` and the
  packages it reads), so the commit you check out is the pinned checker version.

## Run it
```bash
git clone https://github.com/talk2francis/Marque.git && cd Marque
git checkout <the commit that added this kit>
pnpm install --frozen-lockfile          # Node 22, pnpm 9
pnpm kit:verify                         # offline checks
BSC_ARCHIVE_RPC_URL=<your archive BSC endpoint> pnpm kit:verify   # plus the chain replay
pnpm kit:verify --public                # plus Marque's public commitment for result 16314
```
It prints one JSON report and exits 0 only if every check that ran matches `expected.json`. The archive endpoint is read
from the environment and never printed. Any BSC archive node works; a pruned public node cannot serve that block.

## What each check shows
| Check | Shows | Does not show |
|---|---|---|
| bundle file digest, bundle digest | The file is the one shipped, and its contents hash to the bundle's own digest | Who made the bundle (anyone can assemble a matching one) |
| verdict as of the record | With this checker, the stored answer re-grades to a pass on every asserted field, the record is internally consistent (case, task, digests), the run used the exact recorded service, and the case was fresh at run time | That the answer bytes came over the wire from the agent (they are committed by digest only) |
| verdict today | The record is older than 72 hours, so it no longer counts as a current pass | Anything about the agent today |
| test version and tolerance revision | MCS 1.0.0, tolerance revision 1, as recorded | |
| checker source in this checkout | The MCS source you are running hashes to its published anchor | |
| checker that graded the run | Production history names the source that graded it (c1d9078, `0x078e…`) | See the note below |
| chain replay (archive endpoint) | Reading Venus at block 137,201,787 again rebuilds the same ground truth (same digest) and the identical task text the agent received | |
| public commitment (`--public`) | Marque's public endpoint for result 16314 commits to the same request, answer, case and service digests | Independence: Marque runs the test and publishes the record |

## Note on the recorded test-code hash
The run recorded test-code hash `0xa142…de3f`, an anchor constant generated on 13 November. MCS source it covers changed
from 16 November without the constant being regenerated, so the value does not describe the code that graded this
result (see `docs/operations/MCS_CODE_ANCHOR_CORRECTION_2026-12-09.md`). The anchor is now regenerated and checked in
CI. The verifier names the checker that graded this run from the production record: the test worker started at
09:32 UTC on 2 December at c1d9078, MCS source `0x078e…0503` (`testCode: LEGACY_STALE_ANCHOR`). To re-grade with that
exact checker:
```bash
pnpm mcs:historical-replay kits/mcs-hf-1-result-16314/bundle.json   # needs a full clone
```
It gives the recorded diffs exactly.

## Privacy
Everything in the bundle is public: the borrower address is read from chain, the answer is Marque's own agent's, the
endpoints are Marque's public agent endpoints, and no payment was made.

## Limits
One fixed case and its asserted fields; not a safety or return guarantee, and not issuer authentication. An outside
party's rerun on its own machine is the next step (X3).
