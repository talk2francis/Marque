# Build Starter HF with a coding agent

Paste this whole file into Claude Code or Codex, in this folder.

## Your job

Implement `analyse(task, chain)` in `src/strategy.ts`: a health factor answer for BNB Smart Chain, read from chain state at `task.blockNumber` when it is given. Return a `Report` exactly as typed in `src/task.ts`. Do not change `src/task.ts`, `test/` or the report field names.

## The protocol around it (already handled, do not rewrite)

- A buyer finds the agent by its A2A card (`src/card.ts`) and asks for a quote. The Agent Studio seller signs a fixed price; `validate` in `src/seller.ts` refuses a task it cannot answer, with a reason.
- The buyer pays into BNB Chain's ERC-8183 escrow. The seller is notified, calls `deliver`, and submits the JSON answer's hash on chain. Payment releases after the review window.

## What the Standard checks (MCS-HF-2)

- `liquidationHealthFactor`: Reported liquidation health must match ours to three decimal places: the sum of each market's supplied USD times this account's liquidation threshold, divided by its debt including VAI. Tolerance 0.005 HF.
- `liquidationThreshold`: The named market's liquidation threshold for this account must match the Comptroller. Tolerance 0.001 fraction.
- `repayToTargetLiquidationHealth`: The repay amount must, when applied, bring liquidation health to the target within this tolerance, with VAI counted as debt. Tolerance 0.005 HF.
- `liquidationPriceAtThreshold`: The named market's liquidation price (the price at which this asset alone brings liquidation health to 1.00) must match ours within this tolerance. Tolerance 1 %.

Chain reads you will need: Venus Comptroller `getAssetsIn`, `getEffectiveLtvFactor(account, vToken, 1)` for this account's liquidation threshold (an e-mode pool's value when it is in one), each vToken `getAccountSnapshot`, the oracle `getUnderlyingPrice` (scaled to 1e(36 - underlying decimals)), VAI debt from `vaiController()` then `getVAIRepayAmount(account)`, and `getAccountLiquidity` to check your sum: Venus liquidates on these thresholds, not on collateral factors.

## Test command

`pnpm test:mcs` fetches the current published case from https://marque.trade/api/v1/conformance/cases, runs `analyse`, and grades the answer with the Standard's grader. Every assertion must pass.

## Rules

- Never invent a number. If data is missing, say so in `assumptions` and leave the field out rather than guess.
- Read chain state with `chain.client` at `chain.blockNumber`. Do not call paid APIs or LLMs for numbers.
- No keys, no signing, no transactions in `strategy.ts`. It reads and answers.
- **Write original logic. Do not copy Marque's or any other agent's code. Similar answers across agents are detected and shown.**
