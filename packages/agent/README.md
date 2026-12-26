# kyp-agent

KYP for the side that pays. Before a payment, your agent asks the owner's evaluator; this package
makes the call, checks the answer, and lets the payment happen only when a verified verdict allows
it. Everything else is a block with a code that says why.

> **In plain words.** An agent that can pay can be talked into paying. With this package the
> agent's wallet asks a second, independent program first, and does not take its word either: it
> checks the signature and that the answer is about this exact payment.

Spanish: [README.es.md](README.es.md).

## Install

```sh
npm install kyp-agent
```

Node 22.5 or newer.

## Three lines in an x402 client

```ts
import { createKypClient, payWithKyp, withVerdict, x402Payment } from "kyp-agent";

const kyp = createKypClient({
  evaluatorUrl: "https://evaluator.example/mcp", // the owner's evaluator, over MCP
  trustedKeys: ["<the evaluator's public key>"], // the only keys this wallet believes
});

// `accepted` is the entry you chose from the store's 402 answer.
const payment = x402Payment({ payer: myAccount, accepted, decimals: 7 });

const result = await payWithKyp(kyp, payment, async ({ verdict }) => {
  const payload = withVerdict(await buildX402Payload(accepted), verdict); // your x402 client, unchanged
  return send(payload);
});

if (result.outcome === "held") remember(result.review); // the owner decides; ask again with it
if (result.outcome === "blocked") report(result.code); // nothing was paid
```

`pay` is never called on a hold or a block. If `pay` throws, the outcome is `blocked` with code
`PAY_FAILED`: nothing is reported as paid that did not return.

## One line in a client you did not write

Most x402 clients take the fetch they send through. Give them this one and no payment leaves
without the evaluator's `allow`:

```ts
import { wrapFetchWithPayment } from "@x402/fetch";
import { createKypClient, kypX402Fetch, KypPaymentRefused } from "kyp-agent";

const kyp = createKypClient({ evaluatorUrl, trustedKeys: [evaluatorKey] });
const pay = wrapFetchWithPayment(kypX402Fetch({ kyp, payer: myAccount, decimals: 7 }), x402client);

try {
  await pay("https://store.example/checkout", { method: "POST" });
} catch (error) {
  if (error instanceof KypPaymentRefused) report(error.decision, error.code); // "hold" or "block": the payment was not sent
}
```

The client reads the 402, signs and retries. `kypX402Fetch` stops that retry, asks the evaluator
about the payment the `PAYMENT-SIGNATURE` header really carries, and sends it only with a verified
`allow`, with the verdict attached. After a hold, paying the same thing again asks what the owner
decided; the fetch remembers the reference, or takes it from `reviewFor`. It fails closed: a
header it cannot read, an x402 v1 payment, or no evaluator, and nothing is sent.
[`examples/agentpos-buyer`](../../examples/agentpos-buyer) puts it in front of the AgentPOS buyer,
unmodified, on testnet.

## Five minute start

You need an evaluator. One terminal:

```sh
npx kyp-evaluator init my-evaluator        # writes evaluator.seed and policy.json, prints the public key
# edit my-evaluator/policy.json: the paying account and the account it may pay
KYP_EVALUATOR_SEED_FILE=my-evaluator/evaluator.seed KYP_POLICY_FILE=my-evaluator/policy.json npx kyp-evaluator
```

Another terminal, with [`examples/quickstart.ts`](examples/quickstart.ts):

```sh
node quickstart.ts http://127.0.0.1:4810/mcp <public key> <payer> <payee>
```

```
1 USDC: allow, would pay now, attaching verdict 3f1c…
3 USDC: held ABOVE_REVIEW_THRESHOLD
8 USDC: blocked ABOVE_PAYMENT_CAP
```

## What it does, exactly

| You call | It does |
| --- | --- |
| `createKypClient({ evaluatorUrl, trustedKeys, timeoutMs? })` | Refuses to exist with no trusted key or no evaluator address |
| `client.check(payment)` | Calls `kyp_check_payment`, then runs the verification of the specification (section 6) against the payment you described. Returns `allow`, `hold` or `block`; never throws for a refusal |
| `payWithKyp(client, payment, pay)` | `check`, then your `pay` only on `allow` |
| `x402Payment({ payer, accepted, decimals })` | Describes an x402 requirement with CAIP ids and binds the verdict to the store's exact offer. Decimals are never guessed |
| `kypX402Fetch({ kyp, payer, decimals, fetch? })` | A fetch for any x402 v2 client: requests with no payment pass through, a signed payment leaves only with a verified `allow`. Throws `KypPaymentRefused` (`decision`, `code`, `review`, `hint`) otherwise |
| `withVerdict(payload, verdict)` | Puts the verdict under `extensions.kyp` of an x402 payload, where a KYP facilitator reads it |

A block carries one of: the evaluator's failed check (`ABOVE_PAYMENT_CAP`, `PAYEE_NOT_ALLOWED`…), a
verification error (`KYP_UNTRUSTED_EVALUATOR`, `KYP_PAYMENT_MISMATCH`, `KYP_EXPIRED`…), or
`EVALUATOR_UNREACHABLE`, `EVALUATOR_TIMEOUT`, `EVALUATOR_ANSWER_UNREADABLE`, `NO_VERDICT`,
`PAY_FAILED`. `kypX402Fetch` adds `X402_PAYMENT_UNREADABLE` and `X402_VERSION_UNSUPPORTED`.

## Stellar smart accounts

Pass `authorization: { entry, expiration, ruleIds }` (the Soroban authorization entry your agent
signed) in the payment. On `allow`, the outcome carries `authorization`: the same entry with the
evaluator's signature added, which the account asks for. [`examples/agent-mcp`](../../examples/agent-mcp)
does this on testnet; its wallet is built on this package.

## Costs and risks, before you rely on it

- **Cost.** One HTTP round trip to the evaluator per payment, no fee, no chain call. The package
  holds no key and moves no money.
- **It protects an honest wallet from a fooled model.** The check runs in the wallet's process. A
  process that is itself compromised can skip it; that case is covered where the money is, by an
  account or a facilitator that refuses a payment with no verdict. Use both.
- **`kypX402Fetch` is asked after the client signed.** What it stops is the signed payment reaching
  the store. The signature expires on its own; until then it exists in the client's memory.
- **Run the evaluator where the agent cannot reach its key**, over HTTP. Over stdio the agent's
  host starts the evaluator and can read the key.
- **Availability.** If the evaluator is down, payments stop. That is the intended failure.
- **Mainnet.** Nothing here is network specific: the network is in the payment you describe. The
  protocol is a v0 draft and has had no external review.

## Tests

`pnpm --filter kyp-agent test`: 108 tests (33 on `kypX402Fetch`) against the real evaluator and against evaluators that
are absent, broken or lying (wrong key, verdict for another amount, payee or offer, edited body,
forged signature, expired, a hold labelled as allow), over memory and over HTTP.

License: Apache-2.0.
