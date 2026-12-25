# Write your own evaluator

An evaluator is the part of KYP that says yes, wait or no to a payment before it is made. KYP
ships one ([`apps/evaluator-mcp`](../apps/evaluator-mcp/README.md), `npx kyp-evaluator`), but the
protocol does not depend on it: any process that answers one question with a signed verdict is an
evaluator. What it checks is yours to decide. This guide shows the smallest one that works.

Spanish: [WRITE-AN-EVALUATOR.es.md](WRITE-AN-EVALUATOR.es.md).

## Run the example first

[`examples/custom-evaluator`](../examples/custom-evaluator) is an evaluator in one file, about a
hundred lines, with one rule written by hand: a daily budget. (The reference evaluator has
its own since 2026-12-25, with the owner's decision above it.)

```bash
pnpm install
node examples/custom-evaluator/check.ts
```

It starts the evaluator in its own process and asks it six questions through `kyp-agent`, the
client an agent uses. No network, no keys to configure, about two seconds:

```
ok    3 USDC to the store the owner allows: allow
ok    1 USDC to an account the owner did not list: block PAYEE_NOT_ALLOWED
ok    3 more USDC: 6 of today's 5 USDC budget: block ABOVE_DAILY_BUDGET
ok    2 USDC: exactly reaches the budget: allow
ok    a payment from an account this evaluator does not answer for: block PAYER_NOT_SERVED
ok    a client that trusts another key: block KYP_UNTRUSTED_EVALUATOR
```

The client verifies every verdict before it reports `allow`. An evaluator that signs badly, or
signs a payment other than the one it was asked about, shows up there as a block.

## What an evaluator has to do

1. **Answer the MCP tool `kyp_check_payment`.** The question is `payer`, `payee`, `amount`
   (`{ value, asset, decimals }`, where `value` is an integer string in the asset's smallest
   unit), `rail` (`{ protocol, network }`) and optionally the payee's `offer` as text and the
   agent's `context`. Specification 7.1.
2. **Decide.** `allow`, `hold` (a person or an escrow has to act first) or `block`. Record each
   thing you looked at as a check: `{ type, result: "pass" | "fail" | "flag", code? }`. The `code`
   of a failed check is what the agent and its owner will read, so make it say what happened.
3. **Sign a verdict about exactly that payment.** `signVerdict` from `kyp-protocol` hashes and
   signs the body, and refuses to sign one a verifier would reject.
4. **Return `{ decision, verdict }`** as the tool's result.

The body, with what each member is for:

```ts
const body: VerdictBody = {
  v: "kyp-verdict-0",
  id: newVerdictId(),                 // a fresh one every time: relying parties refuse a repeat
  issuedAt: now.toISOString(),
  expiresAt: inFiveMinutes.toISOString(),
  decision,                           // "allow" | "hold" | "block"
  level: 0,                           // 0: policy only. Specification 5 says what 1 and 2 add
  checks,
  evaluator: { id: "https://evaluator.example", alg: "ed25519", key },
  payer: asked.payer,                 // copied from the question, never rewritten
  payee: { account: asked.payee },
  amount: asked.amount,
  rail: asked.rail,
  policyHash,                         // sha256 of the policy applied, so a change of policy is visible
  // offerHash: sha256 of the offer text. Only together with an `offer.match` check (see below)
};
const verdict = await signVerdict(body, seed);
```

A `hold` verdict also carries `hold: { route: "human" | "escrow", ref, account? }`
(specification 4.2). The reference evaluator shows the full cycle: hold, the owner decides through
a door the agent does not have, and a later verdict with `supersedes` releases it.

## Rules that are not optional

- **The key lives where the agent cannot reach it.** Run the evaluator as a separate service, over
  HTTP, on a machine the agent's model does not execute code on. An evaluator started inside the
  agent's process, or over stdio by the agent's host, protects nothing (specification 9).
- **The verdict names the payment it was asked about.** Copy `payer`, `payee`, `amount` and `rail`
  from the question. A relying party compares them with the payment in front of it and refuses any
  difference.
- **Integers only.** Compare amounts as `BigInt` of `amount.value`. Never parse them as floats.
- **Short lives.** A verdict is a statement about now. Five minutes is what the reference uses.
- **No answer is a refusal.** For an account you do not answer for, or a question you cannot read,
  return an error with `{ code, message, hint }` and no verdict. Agents treat that as a block.
- **No custody.** The evaluator key signs statements. It never holds or moves funds.
- **Never print the seed.** Log the public key only.

## Make someone trust it

Trust in KYP is a list of public keys. An evaluator is trusted by whoever puts its key in their
list, and by nobody else:

- The owner's agent: `createKypClient({ evaluatorUrl, trustedKeys: [key] })` from `kyp-agent`.
- A store or facilitator: `verifyVerdict(verdict, { trustedKeys: [key], payment })` from
  `kyp-protocol`, `KYP_TRUSTED_KEYS` on [`apps/facilitator`](../apps/facilitator/README.md), or
  `createChargeGate({ trustedKeys })` from `kyp-mpp`.

A verdict signed by a key outside the list is a block, however valid it looks. The last line of
the example run shows it.

## Check it against the vectors

If your evaluator is not in TypeScript, your verifier side can be checked against the 35
conformance vectors and against random verdicts:

```bash
pnpm conformance -- --cmd "<your command>"     # one request on stdin, one answer on stdout
pnpm --filter kyp-protocol cross --cmd "<your command, line by line>"
```

[`implementations/python`](../implementations/python/README.md) is a verifier written from the
specification alone, and passes both.

## What the example leaves out

It is a starting point, not a product. It keeps the day's spending in memory, so a restart
forgets it. It does not read offers: a verdict that carries `offerHash` must also carry an `offer.match`
check that compared the payment with the offer (specification 4.8), and a store that holds its
own offer refuses a verdict without `offerHash`, so this evaluator is not enough for those
stores. It has no holds, no owner approval, and does not co-sign Stellar smart account
authorizations (specification 7.3), which is what makes a verdict enforceable on chain. The
reference evaluator has those; read [`apps/evaluator-mcp/src/check.ts`](../apps/evaluator-mcp/src/check.ts)
when you need them.
