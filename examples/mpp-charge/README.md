# An agent pays over MPP, under a KYP verdict

The same verdict, on a second rail. An agent buys from a seller over the
[Machine Payments Protocol](https://mpp.dev) (Stellar charge method) on testnet. Before it signs
anything it asks the account owner's evaluator; the seller broadcasts nothing without that
verdict.

Spanish: [README.es.md](README.es.md).

## Run it

```bash
pnpm install
pnpm demo:mpp
```

No API keys and nothing to configure. The first run creates two testnet accounts with friendbot,
gives the paying one 20 test USDC bought on the testnet exchange, and keeps both in
`.state.json`, which is git-ignored. Each run spends 4 test USDC.

## Who runs where

| Process | What it is | Keys it holds |
| --- | --- | --- |
| `apps/evaluator-mcp` | The owner's evaluator, an MCP server. Policy: this seller only, USDC, 5 per payment at most, a person decides above 2, 6 per day at most | the evaluator key |
| `seller.ts` | An MPP server from `mppx` and `@stellar/mpp`, with `requireVerdict` of [`kyp-mpp`](../../packages/mpp/README.md) in front of each paid route | none that move funds |
| `run.ts` | The agent: an `mppx` client with `kypMppClient` spread into it | the paying account's key |

The seller's whole KYP integration is one middleware per route. The agent's is one spread in
`Mppx.create`.

## What it shows

| Scene | What happens | Money moved |
| --- | --- | --- |
| 1. The report, 1 USDC | The evaluator allows, the agent signs, the seller settles | 1 USDC, read from the ledger |
| 2. The dataset, 3 USDC | Held for the owner, nothing signed. The owner approves from the evaluator's command line, the agent asks again and the purchase settles | 0, then 3 USDC |
| 3. The archive, 8 USDC | Blocked, `ABOVE_PAYMENT_CAP`, nothing signed | 0 |
| 4. Paying around KYP | A plain MPP client with a correctly signed payment and no verdict: `403 KYP_VERDICT_MISSING`. The verdict of scene 1 sent again: `403 KYP_REPLAYED`. A real verdict for 1 USDC attached to a 1.5 USDC payment: `403 KYP_PAYMENT_MISMATCH` | 0 |
| 5. The day's budget: the notes, 1.5 USDC | The evaluator has allowed 5 of the day's 6 USDC (purchases 1 and 2, and the 1 USDC verdict of scene 4, which counts although it never paid): `ABOVE_DAILY_BUDGET`, nothing signed | 0 |
| 6. The evaluator is down | `EVALUATOR_UNREACHABLE`, nothing signed | 0 |

Fifteen checks. Every balance is read from Horizon before and after, not computed.

Run of 2026-12-25, with the day's budget: 15 of 15.

Run of 2026-12-22, before that scene existed: 13 of 13. Settled on testnet:
[`1758cd3a…cf6cd77`](https://stellar.expert/explorer/testnet/tx/1758cd3a5c9e15a203725c72f4bae5775e27f58a5ce931c194dadadb3cf6cd77)
(1 USDC) and
[`a9c6b7ca…5d39209`](https://stellar.expert/explorer/testnet/tx/a9c6b7cafa897562b1f619618fd21b37118870d05c0af8d82bbb3c5655d39209)
(3 USDC).

## What it does not show

The paying account here is an ordinary Stellar account, because that is what `@stellar/mpp`
signs with. Scene 4 is refused by the seller's gate, not by the ledger: a seller with no gate
would have been paid. On x402, `pnpm demo:agent` shows the stronger case, where the payer is a
smart account and the ledger itself refuses. See "Costs and what can go wrong" in
[`kyp-mpp`](../../packages/mpp/README.md).

Set `KYP_DEMO_VERBOSE=1` to see the evaluator's and the seller's own logs.

This example pins `@stellar/stellar-sdk` 15 because `@stellar/mpp` 0.7 requires it; the rest of
the repository uses 17.
