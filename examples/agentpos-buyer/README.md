# KYP in front of a buyer it did not write

The [AgentPOS](https://github.com/NovaCorpAI/agentpos) buyer shops at AgentPOS stores on Stellar
testnet, and the owner's KYP evaluator decides on every payment before it leaves. Both sides are
the packages as published on npm (`@agentpos/mcp-buyer` and `@agentpos/site`, 0.1.11), unmodified.

> **In plain words.** AgentPOS lets an AI agent buy from an online store. Its buyer already has a
> spending rule of its own, kept inside the buyer's program. This demo adds a second opinion that
> lives somewhere else: the owner's evaluator. When the two disagree, the evaluator wins, and the
> payment does not go out.

Spanish: [README.es.md](README.es.md).

AgentPOS is built by the same team as KYP. This is a first integration with a product that exists
on its own, not evidence of demand from a third party.

## The whole integration

```ts
import { createBuyerFetch } from "@agentpos/core";
import { BuyerService } from "@agentpos/mcp-buyer";
import { createKypClient, kypX402Fetch } from "kyp-agent";

const kyp = createKypClient({ evaluatorUrl, trustedKeys: [evaluatorKey] });
let through = fetch;
const guarded = kypX402Fetch({ kyp, payer: buyerAccount, decimals: 7, fetch: (input, init) => through(input, init) });

const buyer = new BuyerService({
  profile,
  // AgentPOS lets you choose the fetch its payments go out through. That is all KYP needs.
  payFetchFactory: (core, signer, limits, extensions, fetchImpl) => {
    through = fetchImpl ?? fetch; // the fetch AgentPOS watches its own payments with
    return createBuyerFetch(core, signer, limits, extensions, guarded);
  },
});
```

`kypX402Fetch` works with any x402 v2 client that takes a fetch, not only this one. The client
reads the store's 402, signs and retries; the guarded fetch stops that retry, asks the evaluator
about the payment the header really carries, and sends it only with a verified `allow`, with the
verdict attached. A hold or a block throws `KypPaymentRefused` and the request is never sent.

## Run it

```bash
pnpm install
pnpm demo:agentpos
```

No keys and nothing to configure. The first run creates four throwaway testnet accounts and buys
test USDC with test XLM; it takes a minute or two. Five processes: the evaluator, an ordinary x402
facilitator, two stores, and the buyer.

## The scenes

The buyer's mandate: 10 USDC per payment, 50 a day, any store. The owner's policy in the
evaluator: one store, 5 USDC per payment, a person decides above 2, and a buyer with two stopped
payments in an hour is watched.

| # | What the buyer tries | Mandate | Evaluator | Result |
| --- | --- | --- | --- | --- |
| 1 | Coffee beans, 1 USDC | yes | `allow` | Paid; the store creates the order |
| 2 | A grinder, 3 USDC | yes | `hold` | Not sent. The owner approves, the same purchase is paid |
| 3 | An espresso machine, 8 USDC | yes | `block`, `ABOVE_PAYMENT_CAP` | Nothing moves |
| 4 | Coffee at a store the owner never listed | yes | `block`, `PAYEE_NOT_ALLOWED` | Nothing reaches that store |
| 5 | The 1 USDC coffee of scene 1 again | yes | `hold`, `AGENT_UNDER_WATCH` | The evaluator kept the two stopped payments by name and now asks the owner for everything |
| 6 | Coffee, with the evaluator down | yes | none | `EVALUATOR_UNREACHABLE`: no evaluator, no payment |

Eighteen checks. Every balance is read from the ledger.

## Observed on testnet

Run of 2026-12-26 (UTC): 18 of 18. Buyer `GARG6XLZAQDCH5XJZI4XNB4SAFHBBCOJKAISD7PW3G4IXFXN2422AGRJ`,
store `GBV73DRWR4UOTLNMMHC2CR3RPNBPCEEZT64H7I63JAQX7TGO4FXSKRSW`.

| Scene | Transaction |
| --- | --- |
| 1, coffee, 1 USDC | `682b10d33107c39c02e409414bf2433f9818a83651ff5a84dc357881cacf0bcd` |
| 2, grinder after approval, 3 USDC | `aaeca0e05ffb12e852bdf9afa8e676fe77226e60846de22f70b2d12c6da10e52` |
| 5, coffee after approval, 1 USDC | `4bfb2464a4226f9f28e96a5fc2c9c2270c252aaa1942508cbbb6e68cb6272c87` |

In the first run one purchase failed with a dropped local connection while asking the store for a
cart; the demo now asks for the cart a second time, which moves no money. A later run failed at
scene 3 because the test account held 6 USDC: the x402 client simulates the transfer when it
signs, before KYP is asked, so a payment the account cannot cover fails there, as an error and not
as a verdict. The demo now keeps the account funded for it. The run after that: 18 of 18.

## Against a public store

`public.ts` runs the same integration against an AgentPOS store on the internet, on the network
that store settles on. It starts an evaluator with a policy for that one run: the paying account,
the store's wallet, 5 USDC per payment at most, a person above 1.5.

```bash
cd examples/agentpos-buyer
node public.ts --store https://demo.agentposhq.com --payer <G... address> --dry-run
```

A dry run asks the store what it charges and the evaluator what it would decide. It signs nothing,
needs no key and moves no money. Against the AgentPOS demo store, which settles on **mainnet**, on
2026-12-26:

```
store     AgentPOS Demo Store, https://demo.agentposhq.com, settles on stellar:pubnet
allow     1 USDC, Apoya AgentPOS
hold      2 USDC, Guia de campo AgentPOS (digital): ABOVE_REVIEW_THRESHOLD
allow     1 USDC, Pack de stickers AgentPOS (digital)
```

To buy one item for real, the account's owner runs it in their own shell:

```bash
export KYP_BUYER_SECRET=...                       # the paying account's secret key; never paste it anywhere else
export KYP_RPC_URL=https://mainnet.sorobanrpc.com # any Soroban RPC for mainnet
node public.ts --store https://demo.agentposhq.com --item apoya-agentpos-ap-support --mainnet
```

Before you do, on mainnet:

- **It spends real USDC.** Without `--mainnet` it refuses to start, and it never pays more than
  5 USDC whatever the store asks. The cheapest item of the demo store is 1 USDC.
- **The paying account** needs a USDC trustline and the price in USDC. The store's facilitator pays
  the network fee. It cannot be the store's own wallet.
- **The key stays in your shell.** The script reads it from the environment, hands it to the
  AgentPOS signer and does not pass it to the evaluator's process.
- **Nothing here is audited.** The protocol is a v0 draft; treat the amount as money you can lose.
- **No key to export?** `node wallet.ts new` makes a paying account on your computer and keeps its
  key in a git-ignored file; send it 3 XLM, run `node wallet.ts trust --mainnet`, send it the USDC,
  and `public.ts` uses it with no variable to set.

### Observed on mainnet, 2026-12-26

The account's owner ran it. The evaluator allowed the 1 USDC item, the published AgentPOS buyer
paid, and the store created order `ord_K79tmdV50AH8`.

| | |
| --- | --- |
| Transaction | [`ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303`](https://stellar.expert/explorer/public/tx/ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303), ledger 66201010 |
| Transfer on the ledger | 1.0000000 USDC from `GCEHW5XKQECQ6G5UBPK6W6B3N3HXT7MG5LSZRLJH7RYBBN7VQ7ENZLW6` to the store's wallet `GDTD355XEM6S5DAZGZUO46I3X6YYB4EBHP2UPKA6F7NVGTRCQ7SZNG5P` |
| Store's USDC balance | 0.0404505 before, 1.0404505 after |

One purchase, one allow. The hold and the block were not exercised with money on mainnet: on
mainnet they are the evaluator's answers in the dry run above.

## What this does and does not prove

- **It does:** a buyer KYP did not write is covered with a few lines and no change to it or to the
  store, and the owner's policy holds where the buyer's own mandate would have paid.
- **The check runs in the buyer's process.** A buyer that is itself compromised can skip it, and
  these stores would settle: they use an ordinary facilitator and ask for no verdict. To enforce
  where the money is, pay from a smart account that wants the evaluator's signature or settle
  through the KYP facilitator, as [`examples/agent-store`](../agent-store/README.md) does with
  this same store package.
- **The client has signed when KYP is asked.** What is stopped is the signed payment reaching the
  store. The signature expires on its own in a few minutes.
- **The six scenes settled on testnet,** against local stores. On mainnet one allowed purchase of
  1 USDC settled against the public AgentPOS demo store; nothing else was tried there.

## The owner decides at the keyboard

When the evaluator holds a payment, `public.ts` stops and asks the owner. Only the word
`approve` lets the payment through; anything else rejects it and nothing is sent. The question
is asked in the terminal of the person who ran the script, where the agent's process cannot
answer.

## Two catalogs of Impulsa, on testnet

```bash
pnpm demo:impulsa
```

Impulsa is a platform of small Chilean stores **built by the same team as KYP**. Two of its
stores, TecNova and DulceNova, publish an AgentPOS catalog. This run reads those two live
catalogs (read only), stocks two local AgentPOS stores with them on Stellar testnet with test
wallets, and sends the AgentPOS buyer to each with KYP in front. The item both sell costs
5 USDC, above what the owner lets the agent spend alone, so the evaluator holds it. At the
first store the owner approves and the payment settles; at the second the owner rejects and
nothing moves. 4 of 4 checks, each read from the ledger.

What this is not: the live Impulsa stores were not paid and were not changed, no real money
moved, and it is not demand from a third party. It shows that KYP reads a catalog it did not
write and that a held payment waits for its owner.
