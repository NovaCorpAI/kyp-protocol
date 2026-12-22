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

Not on npm yet: until it is, build it from this repository (`pnpm install`, then
`pnpm --filter kyp-agent pack`) and install the tarball. Node 22.5 or newer.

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
| `withVerdict(payload, verdict)` | Puts the verdict under `extensions.kyp` of an x402 payload, where a KYP facilitator reads it |

A block carries one of: the evaluator's failed check (`ABOVE_PAYMENT_CAP`, `PAYEE_NOT_ALLOWED`…), a
verification error (`KYP_UNTRUSTED_EVALUATOR`, `KYP_PAYMENT_MISMATCH`, `KYP_EXPIRED`…), or
`EVALUATOR_UNREACHABLE`, `EVALUATOR_TIMEOUT`, `EVALUATOR_ANSWER_UNREADABLE`, `NO_VERDICT`,
`PAY_FAILED`.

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
- **Run the evaluator where the agent cannot reach its key**, over HTTP. Over stdio the agent's
  host starts the evaluator and can read the key.
- **Availability.** If the evaluator is down, payments stop. That is the intended failure.
- **Mainnet.** Nothing here is network specific: the network is in the payment you describe. The
  protocol is a v0 draft and has had no external review.

## Tests

`pnpm --filter kyp-agent test`: 75 tests against the real evaluator and against evaluators that
are absent, broken or lying (wrong key, verdict for another amount, payee or offer, edited body,
forged signature, expired, a hold labelled as allow), over memory and over HTTP.

License: Apache-2.0.
