# kyp-protocol

Issue and verify KYP (Know Your Payment) verdicts: a signed `allow`, `hold` or `block` that an
independent evaluator issues before an AI agent pays. Zero dependencies; hashing and signatures
go through WebCrypto. Unaudited.

## Install

```bash
npm install kyp-protocol
```

Node 22.5 or newer, or any runtime with WebCrypto and Ed25519. ES modules only.

No dependencies. CI packs this package, installs it in an empty folder and runs
the example below on every push.

Version 0.0.3 follows the specification as it stands since 2026-12-27: timestamps are compared
to the nanosecond, base64 must be canonical, text that is not Unicode is malformed, and a
presented amount that cannot be read is a payment mismatch and no longer an exception. It
passes the 205 conformance vectors. 0.0.2 accepts some verdicts that 0.0.3 refuses.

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

## Incident reports

From 0.0.2. An evaluator that records what a payer attempted can sign a statement about that
payer, and anyone who trusts its key can check it offline (specification, section 8.1):

```ts
import { signIncidentReport, verifyIncidentReport } from "kyp-protocol";

const report = await signIncidentReport(body, seed);   // body: payer, posture, rule, incidents
const result = await verifyIncidentReport(report, { trustedKeys: [EVALUATOR_PUBLIC_KEY], payer, maxAgeSeconds: 3600 });
```

The signed message starts with `kyp-incidents-0`, so a report's signature never verifies as a
verdict. A report shows what the evaluator recorded; it cannot show that nothing was left out.
`kyp-evaluator export <payer>` produces one.

Evaluators use `signVerdict(body, seed)`. The seed must live in a process the agent's model
cannot run code in.

x402: `kypRequirementExtension`, `kypVerdictExtension`, `readKypRequirement`, `readKypVerdict`
build and read the `extensions.kyp` entry. Verify and settle stay with the official x402 packages.
