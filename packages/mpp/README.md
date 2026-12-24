# kyp-mpp

KYP on the [Machine Payments Protocol](https://mpp.dev), Stellar charge method.
[Español](README.es.md)

> **In plain words.** MPP is another way for an agent to pay a web service: the service answers
> "402, pay me this", the agent signs a transfer, the service broadcasts it. This package adds the
> KYP question in the two places where it can still stop the payment. The agent asks the owner's
> evaluator **before it signs**. The service refuses to broadcast a payment that carries no
> valid verdict.

It is the second rail KYP runs on, after x402. The verdict is the same one, with
`rail.protocol: "mpp"`. Nothing in the verdict format changed.

State: v0 draft, no external review. Ran on Stellar testnet on 2026-12-22. Never run on mainnet.

## Install

```sh
npm install kyp-mpp kyp-agent @stellar/mpp mppx@^0.6.31 @stellar/stellar-sdk@^15 viem@~2.55.0
```

Why `viem` is on that line: `mppx` 0.6 needs `viem`, and `viem` from 2.58 on asks for `mppx`
0.17 or later, so npm refuses the pair (`ERESOLVE`). That conflict is between those two
packages, not in `kyp-mpp`, which does not use `viem`. Naming a `viem` from before that
requirement settles it (checked with npm on 2026-12-24). pnpm installs without it.

`@stellar/mpp` 0.7 needs `@stellar/stellar-sdk` 15 and `mppx` 0.6. `kyp-mpp` itself reads
transactions with whichever `@stellar/stellar-sdk` you have, from 15.1 on (checked with 15.1.0
and 17.5.0). Node 22.5 or later.

The owner's evaluator is [`kyp-evaluator`](../../apps/evaluator-mcp/README.md), version 0.0.2 or
later: 0.0.1 reads x402 offers only and blocks an MPP payment with `OFFER_FORMAT_UNSUPPORTED`.
Its policy file lists the rail:

```json
{ "rails": [{ "protocol": "mpp", "network": "stellar:testnet" }] }
```

## The paying side

An `mppx` client with one more line. No allow, no signature.

```ts
import { Mppx } from "mppx/client";
import * as stellar from "@stellar/mpp/charge/client";
import { createKypClient } from "kyp-agent";
import { kypMppClient, KypPaymentRefused } from "kyp-mpp";

const kyp = createKypClient({ evaluatorUrl: "http://127.0.0.1:4810/mcp", trustedKeys: [OWNER_EVALUATOR_KEY] });

const mppx = Mppx.create({
  polyfill: false,
  methods: [stellar.charge({ keypair, mode: "pull" })],
  ...kypMppClient({ kyp, payer: keypair.publicKey(), decimals: 7 }),
});

try {
  const response = await mppx.fetch("https://seller.example/report");
} catch (error) {
  if (error instanceof KypPaymentRefused) {
    // error.decision is "hold" or "block"; error.code says why; nothing was signed.
    // On a hold, error.review is the reference to ask again with once the owner has decided.
  }
}
```

`kypMppClient` returns the two things `Mppx.create` accepts for this: `onChallenge`, which asks
the evaluator when the 402 arrives and throws `KypPaymentRefused` on a hold or a block, and
`fetch`, which adds the verdict to the request that carries the payment, in the `KYP-Verdict`
header. Pass `reviewFor` to ask again after a hold, and `context` to tell the evaluator what the
payment is for.

## The charging side

One middleware in front of MPP's own handler.

```ts
import { Mppx } from "mppx/express";
import { Store } from "mppx/server";
import * as stellar from "@stellar/mpp/charge/server";
import { requireVerdict } from "kyp-mpp";

const kyp = requireVerdict({ trustedKeys: [EVALUATOR_KEY], network: "stellar:testnet", decimals: 7 });

app.get("/report", kyp, mppx.charge({ amount: "1" }), (req, res) => res.json({ report: "…" }));
```

A request with no payment passes, so MPP still answers with its 402 challenge. A request that
carries a payment is read: the gate decodes the transaction the client signed, takes payer,
payee, amount and token **from the transaction**, and runs the verification of section 6 of the
spec against them. Anything short of a valid `allow` for exactly that transfer gets `403` and a
typed error, and never reaches MPP.

Not on Express? `createChargeGate(options)` is the same check as a function of two header
values, for any server.

| Option | Meaning |
| ------ | ------- |
| `trustedKeys` | Base64 public keys of the evaluators this server accepts. Empty throws |
| `network` | `stellar:testnet` or `stellar:pubnet` |
| `decimals` | Decimals of the token charged in. Never guessed: USDC has 7 on Stellar |
| `minLevel` | Lowest conformance level accepted. Default 0 |
| `used` | Where used verdict ids are kept, so one verdict pays once. Default: memory |
| `onAllowed` | Called with the verdict and the transfer when a payment is let through |

## What the refusals mean

Every refusal is `{ code, message, hint }`.

| Code | When |
| ---- | ---- |
| `KYP_VERDICT_MISSING` | A payment with no `KYP-Verdict` header |
| `KYP_VERDICT_UNREADABLE` | The header is not base64url JSON |
| `KYP_PAYMENT_UNREADABLE` | The credential cannot be read, or the transaction is not one SEP-41 transfer |
| `KYP_PUSH_UNSUPPORTED` | A push-mode payment: it was broadcast before the server saw it |
| `KYP_PAYMENT_MISMATCH` | The verdict is for another payer, payee, amount, token, rail or network |
| `KYP_REPLAYED` | That verdict already let a payment through |
| `KYP_HOLD_PENDING`, `KYP_BLOCKED` | The verdict is a hold or a block |
| `KYP_UNTRUSTED_EVALUATOR`, `KYP_BAD_SIGNATURE`, `KYP_HASH_MISMATCH`, `KYP_EXPIRED`, `KYP_NOT_YET_VALID`, `KYP_LEVEL_TOO_LOW`, `KYP_MALFORMED` | As in `kyp-protocol` |

On the paying side, `KypPaymentRefused.code` is the evaluator's failed check
(`ABOVE_PAYMENT_CAP`, `ABOVE_REVIEW_THRESHOLD`, `PAYEE_NOT_ALLOWED`…), a verification error, a
reason no verdict was obtained (`EVALUATOR_UNREACHABLE`, `EVALUATOR_TIMEOUT`…),
`MPP_METHOD_UNSUPPORTED` or `MPP_CHALLENGE_UNREADABLE`.

## Try it on testnet

From a clone of the repository, with nothing to configure:

```sh
pnpm install
pnpm demo:mpp
```

It creates two testnet accounts, starts an evaluator and an MPP seller as separate processes, and
runs five scenes: allowed, held then approved by the owner, blocked, paying around KYP three
ways, and the evaluator down. See [`examples/mpp-charge`](../../examples/mpp-charge/README.md).

Run of 2026-12-22, 13 of 13 checks, two payments settled:

| Purchase | Transaction on testnet |
| -------- | ---------------------- |
| 1 USDC, allowed | [`1758cd3a…cf6cd77`](https://stellar.expert/explorer/testnet/tx/1758cd3a5c9e15a203725c72f4bae5775e27f58a5ce931c194dadadb3cf6cd77) |
| 3 USDC, held, then approved by the owner | [`a9c6b7ca…5d39209`](https://stellar.expert/explorer/testnet/tx/a9c6b7cafa897562b1f619618fd21b37118870d05c0af8d82bbb3c5655d39209) |

## Going to mainnet

Not done by us yet. What changes, in order:

1. `network: "stellar:pubnet"` in the gate, in `stellar.charge` on both sides, and in the
   evaluator's policy (`rails` and the asset id). The USDC contract on mainnet is
   `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`.
2. A `used` store shared by every instance of the server, with an atomic check-and-set. The
   default keeps ids in memory: two instances would each accept the same verdict once. MPP's own
   `Store.memory()` has the same limit and needs the same answer.
3. The evaluator's key in a process the agent's model cannot reach, and its public key given to
   the seller out of band.
4. A first payment of a small amount with your own funds, checked on a block explorer, before
   anything else.

## Costs and what can go wrong

- **Money.** KYP charges nothing. Each charge is one transaction: on testnet on 2026-12-22 the
  network fee was 7,244 stroops (0.0007244 XLM), paid by the payer. The seller can pay it instead
  with MPP's `feePayer`; that mode was not run with this gate.
- **Time.** One extra round trip to the evaluator before signing. The whole demo, with two
  settled payments, took 20 seconds.
- **The check is not on chain here.** With `@stellar/mpp` the payer is an ordinary account that
  signs with its own key. What stops a payment is the client's hook and the seller's gate. A
  wallet that skips the hook, paying a seller that has no gate, is stopped by nothing. On x402
  with an OpenZeppelin smart account, KYP's policy contract makes the ledger refuse; MPP has no
  such path yet.
- **A verdict is spent when the gate lets the payment through**, before MPP settles it. If the
  settlement then fails, the payer asks the evaluator again.
- **Pull mode only.** Push mode is refused. MPP's Session (payment channel) mode is not covered:
  the client hook refuses it with `MPP_METHOD_UNSUPPORTED`.
- **The offer.** The verdict is bound to the challenge's `request` as the MPP client hands it
  over, serialized again as JSON. The seller's gate does not recheck that hash: it checks the
  payment itself.
- **Dependencies move.** Checked with `@stellar/mpp` 0.7.1 and `mppx` 0.6.31. The credential
  format this package reads (`Authorization: Payment <base64url JSON>`) is MPP's HTTP transport.

## Tests

```sh
pnpm --filter kyp-mpp test
```

116 tests against a real evaluator in memory: every refusal above, tampered and replayed
verdicts, verdicts for another amount, payee, payer, token, rail and network, malformed
credentials and transactions, and the paying side signing nothing unless the verdict is a
verified allow.

## License

Apache-2.0.
