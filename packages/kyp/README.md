# kyp-protocol

Issue and verify KYP (Know Your Payment) verdicts: a signed `allow`, `hold` or `block` that an
independent evaluator issues before an AI agent pays. Zero dependencies; hashing and signatures
go through WebCrypto. Unaudited.

## Install

```bash
npm install kyp-protocol
```

Node 22.5 or newer, or any runtime with WebCrypto and Ed25519. ES modules only.

The first release is not on the npm registry yet. Until it is, build the same package from a clone:
`pnpm install`, then `npm pack` inside `packages/kyp`, then `npm install ./kyp-protocol-0.0.1.tgz`
in your project. CI installs and runs it that way on every push.

## Five minute start

Save this as `quickstart.ts` ([examples/quickstart.ts](https://github.com/NovaCorpAI/kyp-protocol/blob/main/packages/kyp/examples/quickstart.ts)) and run `node quickstart.ts` (Node 22.18 or newer runs TypeScript
directly). It signs a verdict as an evaluator would, then verifies it twice as a store or a
facilitator would: once against the payment it was issued for, once against a larger one.

```ts
import { newVerdictId, publicKeyFromSeed, signVerdict, verifyVerdict, type VerdictBody } from "kyp-protocol";

// The evaluator's side: a throwaway key for this example. A real one lives where the agent cannot reach it.
const seed = crypto.getRandomValues(new Uint8Array(32));
const key = await publicKeyFromSeed(seed);
const now = new Date();
const body: VerdictBody = {
  v: "kyp-verdict-0",
  id: newVerdictId(),
  issuedAt: now.toISOString(),
  expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
  decision: "allow",
  level: 0,
  checks: [{ type: "policy.limits", result: "pass" }],
  evaluator: { id: "https://evaluator.example", alg: "ed25519", key },
  payer: "stellar:testnet:CPAYER",
  payee: { account: "stellar:testnet:GPAYEE" },
  amount: { value: "10000000", asset: "stellar:testnet/sep41:CUSDC", decimals: 7 },
  rail: { protocol: "x402", network: "stellar:testnet" },
  policyHash: "0".repeat(64),
};
const verdict = await signVerdict(body, seed);

// The relying party's side: the payment actually presented, and the keys it trusts.
const payment = { payer: body.payer, payee: "stellar:testnet:GPAYEE", amount: body.amount, rail: body.rail };
const good = await verifyVerdict(verdict, { trustedKeys: [key], payment });
console.log("same payment:", good.ok ? good.decision : good.error.code);

const more = { ...payment, amount: { ...body.amount, value: "90000000" } };
const bad = await verifyVerdict(verdict, { trustedKeys: [key], payment: more });
console.log("larger amount:", bad.ok ? bad.decision : bad.error.code);
```

```text
same payment: allow
larger amount: KYP_PAYMENT_MISMATCH
```

## Verifying

```ts
import { verifyVerdict } from "kyp-protocol";

const result = await verifyVerdict(verdict, {
  trustedKeys: [EVALUATOR_PUBLIC_KEY],          // trust comes from your list only
  payment: { payer, payee, amount, rail },      // the payment actually presented
  offer: paymentRequiredAsReceived,             // optional: binds the verdict to the quote
  minLevel: 0,
});

if (!result.ok) throw new Error(result.error.code); // anything not ok is a block
```

`verifyVerdict` runs section 6 of the [specification](https://github.com/NovaCorpAI/kyp-protocol/blob/main/spec/kyp-v0.md) in order and never
throws on a bad verdict. Errors are `{ code, message, hint }`.

Evaluators use `signVerdict(body, seed)`. The seed must live in a process the agent's model
cannot run code in.

x402: `kypRequirementExtension`, `kypVerdictExtension`, `readKypRequirement`, `readKypVerdict`
build and read the `extensions.kyp` entry. Verify and settle stay with the official x402 packages.
