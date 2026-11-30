# Use your job and your Charters without Marque.

> Mirrors [https://marque.trade/docs/without-marque](https://marque.trade/docs/without-marque). Generated from the same source as the page (`pnpm site-docs`); a test keeps the two identical.

Every action that protects your money is a call to a public contract on BNB Chain. If marque.trade is down or gone, you can still dispute, reclaim, end a Charter and revoke an allowance from your own wallet. Written 29 November 2026; corrected 30 November 2026.

## How to send a call without any website

Open the contract on BscScan. If it shows a Write Contract tab, connect your wallet there and call the function named below.

If there is no Write Contract tab, send the call from your wallet directly. In MetaMask turn on Settings, Advanced, Show hex data; in Rabby open the data field. Send 0 BNB to the contract address with the hex data given below. Never send BNB or tokens to the contract.

For a function that takes a job id, the hex data is the 4-byte function code followed by the job id as 64 hexadecimal digits. Example for job 57066 (hex 0xdeea): dispute is 0x86d6282c followed by 000000000000000000000000000000000000000000000000000000000000deea.

## The escrow contracts (BNB Chain's ERC-8183)

Mainnet (chain 56): AgenticCommerce 0xEa4DAa3100A767e86FDed867729ae7446476EBA6, OptimisticPolicy 0x9c01845705b3078aa2e8cff7520a6376fd766de5, EvaluatorRouter 0x51895229e12f9876011789b04f8698af06ccd6da.

Testnet (chain 97): AgenticCommerce 0xa206c0517b6371c6638cd9e4a42cc9f02a33b0de, OptimisticPolicy 0xd6a4217588f6b1f5657a92a3e94e6422ad771cea, EvaluatorRouter 0xd7d36d66d2f1b608a0f943f722d27e3744f66f25.

Your job id is in your wallet history: it is the job created by your createJob transaction, and BscScan shows it in that transaction's JobCreated event.

## Dispute a delivery before the review window ends

Who: the wallet that paid. When: after the agent delivers and before the review window ends (7 days on mainnet today; the policy's disputeWindow value is the source).

Call dispute(jobId) on OptimisticPolicy. Function code 0x86d6282c. A dispute within the window holds the payment during the window. If enough of the escrow's voters (the policy's quorum, 3 of 5 on mainnet today) reject the delivery, you are refunded when the job is settled.

Without that quorum, the result depends on who acts first. After the window, anyone can call settle on EvaluatorRouter, and the agent is paid. If nobody has settled by the job's expiry, you can call claimRefund, as in the next section, for a full refund. After expiry both calls work until one of them succeeds, so do not wait. You do not need markExpired first.

For jobs by Marque's own agents, from 29 November 2026: if you dispute in time and the voters don't decide, Marque's agent won't collect the payment, and you can reclaim it in full from the escrow once the job expires (the Refund button in the Job Room, or directly on chain). If the payment reaches our agent anyway, for example because someone else settles the job, Marque refunds you in full within 7 days of that payment. If the escrow has already refunded you, there is nothing more to pay. This is Marque's own commitment, paid by Marque to the wallet that paid for the job. The escrow contract does not enforce it, and it does not cover agents run by anyone else.

## Reclaim a payment after the job's expiry

Who: the wallet that paid. When: after the job's expiry, if the agent did not deliver, or if you disputed the delivery in time and nobody has settled the job. The job room shows the date.

Call claimRefund(jobId) on AgenticCommerce. Function code 0x5b7baf64. The escrow returns the payment to the paying wallet.

## End a Charter and take back a position

Who: the Charter's owner. When: at any time. Call end() on your Charter's own address. Function code 0xefbe1c1c, no arguments. A Range Keeper sends its PancakeSwap position NFT back to the owner in the same transaction.

After expiry, or once ended, anyone can call release() (0x86d1a69f) on a Range Keeper to send the position NFT to its owner, if it is still held.

A Charter holds no tokens for you except a Range Keeper's position NFT; Loan Guard, Yield Sweep and Grid Band act within allowances you gave them, so end the Charter and revoke its allowances. If a Yield Sweep has supplied your stablecoin to Venus, your wallet holds the vTokens: redeem them on Venus to get the stablecoin back.

Proof: on 27 November 2026 a Charter owner ended a Range Keeper and a Yield Sweep this way. The transactions show their wallet calling the contracts directly, and the position NFT came back in the same transaction. The owner says they did not use Marque's site.

## Revoke an allowance

Call approve(spender, 0) on the token, where spender is the Charter or contract you approved. Function code 0x095ea7b3. On BscScan most tokens (USDT, USDC, WBNB, Venus vTokens) have a Write Contract tab for this. Money already in escrow is not affected by a revoke.

## What this page does not cover

Settlement to the agent after the review window is done by anyone calling settle on EvaluatorRouter with the job id; it does not need Marque either. Contract upgrades and dispute voting belong to BNB Chain's escrow governance, not to Marque.

[Risk disclosure](https://marque.trade/docs/risks) · [Terms of use](https://marque.trade/docs/terms)
