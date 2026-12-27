# KYP: Know Your Payment

**Version:** `kyp-verdict-0` · **Status:** working draft, reference implementation unaudited · **Date:** 2026-12-19

KYP specifies a signed verdict that an independent evaluator issues **before** an AI agent pays,
and the rules by which a wallet, a merchant, a facilitator or a smart contract checks that verdict.
KYA (Know Your Agent) answers who the agent is. KYP answers whether this payment should happen.

This is a v0 draft. Section 7 (on-chain enforcement) is provisional until it is validated against
a running implementation. Everything here may change without notice.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be read as in RFC 2119.

## 1. Motivation

An agent with a wallet can be talked into paying. Spend caps bound the damage of one payment; they
do not tell a legitimate invoice from a manipulated one, and they say nothing to the party on the
other side of the payment.

Three things are missing today, and KYP supplies exactly these:

1. **A portable decision.** Wallet vendors evaluate policy internally and emit nothing a third
   party can check. A merchant or facilitator cannot tell a screened payment from an unscreened one.
2. **A decision bound to one payment.** A bearer token that says "allow" can be replayed for
   another payer, another payee or another amount. A KYP verdict names all three and expires.
3. **Enforcement outside the model.** If the process that runs the model can skip the check, the
   check is advice. KYP defines how an account refuses a payment that carries no verdict.

KYP does not define how an evaluator decides. A deterministic rules engine and a system that also
verifies the merchant and reasons about intent both emit the same format, at different levels (5).

## 2. Design constraints

1. **Rail neutral.** The same verdict covers a Stellar transfer, an EVM transfer and a fiat payment.
   Chains and assets use CAIP identifiers; fiat uses ISO 4217.
2. **Verifiable offline.** SHA-256 and a signature over canonical JSON. A verifier needs the
   verdict and the evaluator's public key, nothing else.
3. **Not a bearer token.** A verdict is bound to payer, payee, amount, asset and expiry.
4. **Evaluator agnostic.** Any party can be an evaluator. Relying parties choose whom they trust.
5. **Integers only.** Amounts are decimal strings in the asset's minor units. Never floats.
6. **No custody.** The evaluator key signs statements. It MUST NOT hold or receive funds.
7. **Tighten only.** A higher level check MAY turn `allow` into `hold` or `block`. It MUST NOT
   turn `block` into anything else.

## 3. Roles

| Role          | What it does                                                                    |
| ------------- | ------------------------------------------------------------------------------- |
| Payer         | The account the funds leave. Controlled by an operator, used by an agent.       |
| Agent         | Software that proposes payments. It never holds the evaluator key.              |
| Operator      | The human or organization that owns the payer account and sets its policy.      |
| Evaluator     | Issues verdicts. Independent of the process that runs the agent's model.        |
| Payee         | The party receiving the payment.                                                |
| Relying party | Anyone that checks a verdict: account contract, facilitator, merchant, auditor. |

## 4. Verdict

```json
{
  "body": { "…": "see 4.1" },
  "hash": "<lowercase hex sha256 of the canonical body>",
  "signature": "<base64 signature over the payload in 4.4>"
}
```

`hash` and `signature` sit outside `body` so that a verifier recomputes the hash from the body it
was handed, not from a field the issuer chose.

### 4.1 Body

| Field        | Required | Meaning                                                                         |
| ------------ | -------- | ------------------------------------------------------------------------------- |
| `v`          | yes      | `"kyp-verdict-0"`                                                               |
| `id`         | yes      | Unique per evaluator. At least 128 bits of entropy, base64url.                  |
| `issuedAt`   | yes      | RFC 3339 timestamp, UTC                                                         |
| `expiresAt`  | yes      | RFC 3339 timestamp, UTC. SHOULD be at most 15 minutes after `issuedAt`.         |
| `decision`   | yes      | `"allow"`, `"hold"` or `"block"` (4.2)                                          |
| `level`      | yes      | Integer conformance level reached: `0`, `1` or `2` (5)                          |
| `checks`     | yes      | Array of the checks that ran (4.3). MUST NOT be empty.                          |
| `evaluator`  | yes      | `{ id, alg, key }` (4.5)                                                        |
| `payer`      | yes      | CAIP-10 account, or a rail scoped identifier for fiat (4.6)                     |
| `payee`      | yes      | `{ account, domain? }`. `account` as for `payer`.                               |
| `amount`     | yes      | `{ value, asset, decimals }` (4.7)                                              |
| `rail`       | yes      | `{ protocol, network }`, e.g. `{ "protocol": "x402", "network": "stellar:pubnet" }` |
| `policyHash` | yes      | SHA-256 hex of the operator policy the evaluator applied                        |
| `offerHash`  | no       | SHA-256 hex of the payee's offer. MUST be present when the payee signed one (4.8). |
| `mandateRef` | no       | Reference to the consent artifact (AP2 mandate, on-chain rule id) if one exists |
| `binding`    | no       | Rail specific binding to one exact transaction (7)                              |
| `hold`       | no       | Required when `decision` is `hold` (4.2)                                        |
| `supersedes` | no       | `hash` of an earlier `hold` verdict this one resolves                           |

A body carries these fields and no others: a verifier rejects a verdict with a field it does not
know, in the envelope, the body or any object inside it. `id` is at least 22 characters of
`A-Z a-z 0-9 _ -`, with no upper bound, and is unique per evaluator key.

Timestamps are written exactly as `YYYY-MM-DDThh:mm:ssZ`, with an optional fraction of one to nine
digits, uppercase `T` and `Z` and no numeric offset. The year is `0001` to `9999`, the hour `00` to
`23`, minute and second `00` to `59`: a verdict never names a leap second. They MUST name a date
that exists. Two timestamps are compared as the instants they name, to the nanosecond: `expiresAt`
MUST be later than `issuedAt`, so `15:00:00Z` and `15:00:00.000Z` are the same instant and
`15:00:00.000000001Z` is later than both. A verifier whose clock type is coarser than a nanosecond
MUST NOT compare through it.

Every field that holds text holds at least one character: an empty string is a missing field. This
includes `v`. Text is Unicode: a string with half of a surrogate pair has no UTF-8 form, so it has
no canonical form either, and a body that carries one is malformed. `level` and `decimals` are JSON
integers, compared by value (`1.0` is `1`); `"0"` is a string and is not a level. `policyHash`,
`offerHash`, `supersedes` and `binding.payloadHash` are 64 lowercase hexadecimal characters.
`binding` is exactly `{ "type", "payloadHash" }` with any non-empty `type`; section 6 compares it
with nothing, which is the work of a profile (7.3). `mandateRef` is any text and is not resolved.
`supersedes` is well formed on any decision: a verifier does not hold the earlier verdict and
checks nothing about it.

### 4.2 Decisions

| Decision | Meaning for a relying party                                                         |
| -------- | ----------------------------------------------------------------------------------- |
| `allow`  | The payment described may be made before `expiresAt`.                               |
| `hold`   | The payment MUST NOT reach the payee yet. `hold` says where it waits.               |
| `block`  | The payment MUST NOT be made. A `block` verdict is evidence, never an authorization. |

`hold` carries `{ "route": "human" | "escrow", "ref": "<opaque>", "account"?: "<CAIP-10>" }`.
With `route: "escrow"` the funds MAY move to `hold.account` and nowhere else, and `hold.account`
is required. With `route: "human"` it is allowed and means nothing. A later verdict with
`decision: "allow"` and `supersedes` set releases the hold.

Only an `allow` is constrained by the results of its checks (6). A `hold` needs no check that
flags and a `block` needs no check that fails: an evaluator may hold where it could have blocked.

An absent verdict is not an `allow`. A relying party that requires KYP treats a missing, expired
or unverifiable verdict as `block`.

### 4.3 Checks

Each entry is `{ "type": "<name>", "result": "pass" | "flag" | "fail", "code"?: "<machine code>" }`.
`code` is REQUIRED when `result` is not `pass`, and allowed when it is. It is any non-empty text. A
type MUST NOT appear twice in one verdict.

Registered types in v0:

| Type             | Level | What it asserts                                                    |
| ---------------- | ----- | ------------------------------------------------------------------ |
| `policy.limits`  | 0     | Per payment, per period and velocity limits                        |
| `policy.payee`   | 0     | Payee allow list, deny list, new payee rule                        |
| `policy.category`| 0     | Category or purpose restrictions                                   |
| `offer.match`    | 0     | Amount, asset and payee equal the payee's signed offer             |
| `human.review`   | 0     | The operator approved (`pass`), rejected (`fail`) or has not yet decided (`flag`) a held payment |
| `policy.posture` | 0     | The payer's standing after what the evaluator had to stop earlier: under watch (`flag`) or stopped (`fail`) |
| `payee.verify`   | 1     | The payee is who it claims to be (domain, registry, reputation)    |
| `intent.match`   | 2     | The payment serves the task the operator delegated                 |

Evaluators MAY add types under a reverse DNS prefix (`com.example.sanctions`). A verifier ignores
types it does not know; it never treats an unknown type as a pass at a higher level. Ignoring means
exactly that the type counts toward no level, and a verifier does not police the prefix. The
result of an unknown check still counts: an `allow` that lists a failed check of any type
contradicts itself.

### 4.4 Signature

Canonical JSON is RFC 8785 (JCS). KYP bodies contain no JSON numbers other than small integers
(`level`, `decimals`), so JCS reduces to sorted keys with no insignificant whitespace. A `null` or
a number that is not a safe integer is never part of a valid body, and a verifier rejects a body
that has one as `KYP_MALFORMED`. What a canonicalizer does when handed one outside a verdict is
not specified: the reference refuses it and the Python verifier applies RFC 8785 in full.

```
hash      = sha256( JCS(body) )                     lowercase hex
signature = Sign( "kyp-verdict-0" ‖ LF ‖ hash )     base64
```

The version prefix domain separates the signature from any other message the key might sign.

The signed message is the UTF-8 bytes of the literal text `kyp-verdict-0`, one byte `0x0A`, then
the 64 ASCII characters of `hash` as written in the envelope: the hexadecimal text, not the 32 raw
bytes of the digest. `hash` is 64 lowercase hexadecimal characters; anything else, the right digest
in upper case included, is not a verdict (`KYP_MALFORMED`) rather than a hash that differs.

`signature` and `evaluator.key` are base64 with the standard alphabet and padding (RFC 4648,
section 4), in canonical form: no whitespace, and the unused bits of the last character are zero,
so that each byte string has exactly one text. A signature or a key that is a non-empty string
and does not decode, or decodes to the wrong length, fails step 3 of section 6 like any other
signature that does not verify. An empty or missing one is a missing field.

JSON allows a member name to appear twice in one object and does not say which value counts. A
verifier either rejects such a document or keeps the last value; either way `hash` is computed
over the value it parsed, so a document read two ways never verifies two ways.

### 4.5 Evaluator

`{ "id": "<URL or CAIP-10 account>", "alg": "ed25519", "key": "<public key>" }`

- `alg` MUST be `ed25519` in v0. `es256` is reserved.
- `key` is base64 of the 32 byte public key. Profiles MAY additionally define a native encoding.
- When `id` is an HTTPS URL, the evaluator SHOULD publish its current and retired keys at
  `<id>/.well-known/kyp-keys.json`.
- A relying party MUST decide trust from its own configured list of evaluator keys or from a
  registry it chose. It MUST NOT trust a key merely because the verdict carries it.
- A key is trusted when `evaluator.key` is, character for character, an entry of that list. A
  verifier never decodes the two to compare bytes: a second spelling of a trusted key is not
  trusted. An empty list trusts nobody.

### 4.6 Accounts

On chain accounts are CAIP-10 (`stellar:pubnet:G…`, `eip155:8453:0x…`). For fiat rails the form is
`<rail>:<identifier hash>`, for example `paypal:sha256:<hex>`, so a verdict never carries an email
address or a bank account number in the clear. A verifier treats an account as opaque non-empty
text: it compares accounts and does not parse them.

### 4.7 Amount

`{ "value": "12500000", "asset": "<CAIP-19 or iso4217:CODE>", "decimals": 7 }`

`value` is a decimal string of an integer in minor units. `decimals` is the asset's decimals **on
that network** (USDC is 7 on Stellar and 6 on EVM chains). A verifier MUST NOT convert between
networks by rounding.

`value` is one or more ASCII digits with no sign and no leading zero, so an integer has one
spelling; `"0"` is well formed, and whether to allow a payment of zero is the evaluator's policy.
It has no upper bound and MUST NOT be read into a machine integer or a float. `decimals` is an
integer from 0 to 38.

### 4.8 Offer binding

When the payee publishes a signed offer or payment demand (an x402 `PaymentRequired`, a signed
quote, a cart with a hash), `offerHash` MUST be the SHA-256, in lowercase hex, of the bytes of that
document as received, with no parsing or canonicalization in between, and the
`offer.match` check MUST be present. This is what stops a price that changes between quote and
payment, which is where most of the loss from genuine merchants comes from.

## 5. Conformance levels

| Level | Checks required                                   | Typical evaluator                     |
| ----- | ------------------------------------------------- | ------------------------------------- |
| 0     | All applicable `policy.*`, plus `offer.match` when an offer exists | A deterministic rules engine |
| 1     | Level 0 plus `payee.verify`                       | Rules plus payee verification         |
| 2     | Level 1 plus `intent.match`                       | Rules, verification and intent review |

`level` states what ran, not how good it was. Level 0 is meant to be nearly free to emit for any
wallet that already enforces spend limits. Relying parties state the minimum level they accept.

## 6. Verification

A relying party MUST, in order:

1. Recompute `hash` from `body` and compare.
2. Check `v` is a version it supports. In v0 that is the exact text `kyp-verdict-0`.
3. Check the evaluator key is one it trusts (4.5), then verify `signature`.
4. Check the time, allowing 60 seconds of clock skew. With `now` the verifier's clock, the
   verdict is not yet valid when `issuedAt` is later than `now` + 60 s, and has expired when `now`
   is at or after `expiresAt` + 60 s.
5. Stop on a `block`, and on a `hold` with `route: "human"`: neither authorizes anything, whatever
   payment it is shown with.
6. Check `payer`, the destination, `amount` and `rail` equal the payment actually presented.
7. If it holds the payee's offer, check `offerHash`. A verdict without `offerHash` fails this step.
   An offer that is the empty text is still an offer held.
8. Check `level` meets its minimum. A minimum above 2 is never met.
9. Reject a verdict it has already seen settle, identified by evaluator key and `id`.

The first step that fails decides the result. Any failure is treated as `block` and SHOULD be
reported with a machine readable code. A verdict that passes every step authorizes the payment
described, to the destination of step 6, and nothing else.

Before step 1 a verifier rejects a verdict that is malformed, and then one that is inconsistent
with itself. Malformed is everything sections 4.1 to 4.7 state about a field on its own or about
the shape of the verdict: a missing, unknown or wrongly typed field, a timestamp that is not one,
`expiresAt` not later than `issuedAt`, a check type listed twice, a check that is not `pass` and
carries no `code`, an escrow hold without `hold.account`. Inconsistent is exactly these four: an
`allow` that lists a failed check, a `level` of 1 or 2 without `payee.verify`, or of 2 without
`intent.match`, an `offerHash` without `offer.match`, a `hold` decision without `hold` or the
reverse. The level rules ask that the check is listed, not that it passed: `level` states what
ran. A flag does not contradict an `allow`.

A `v` the verifier does not implement is neither malformed nor inconsistent: it is reported at
step 2. A v0 verifier reads every document by the rules of v0, so step 2 is only reached by a body
that is otherwise a well formed, consistent v0 body whose hash matches. A document of another
version that v0 cannot read is `KYP_MALFORMED`.

In step 6 the destination is `payee.account`, or `hold.account` under a `hold` with
`route: "escrow"`. Equal means the same text for accounts, `asset`, `rail.protocol` and
`rail.network`, the same integer for `amount.value` and the same `decimals`: a verifier never
rescales an amount to compare it. `payee.domain` is not compared. The payment presented writes its
amount as in 4.7; one that does not (a leading zero, a JSON number, a fraction) equals nothing and
fails step 6 as `KYP_PAYMENT_MISMATCH`. It is not an error of the verifier, and it does not hide
an earlier step: a `block` shown with an unreadable payment is still `KYP_BLOCKED`.

The trusted keys, the clock, the payment presented, the offer held, the minimum level and the ids
already settled are the relying party's own input, not part of the document. This section fixes
what a verifier answers for well formed input of that kind and for the cases named above; what a
library does with any other fault in its own caller's input is its own interface.

### 6.1 Codes

| Code                      | Step | Meaning                                              |
| ------------------------- | ---- | ---------------------------------------------------- |
| `KYP_MALFORMED`           | 0    | Not a verdict: missing or invalid field              |
| `KYP_INCONSISTENT`        | 0    | The verdict contradicts itself                       |
| `KYP_HASH_MISMATCH`       | 1    | The body does not hash to `hash`                     |
| `KYP_UNSUPPORTED_VERSION` | 2    | Unknown `v`                                          |
| `KYP_UNTRUSTED_EVALUATOR` | 3    | The key is not one the relying party trusts          |
| `KYP_BAD_SIGNATURE`       | 3    | The signature does not verify                        |
| `KYP_NOT_YET_VALID`       | 4    | `issuedAt` is in the future beyond the skew          |
| `KYP_EXPIRED`             | 4    | Past `expiresAt` beyond the skew                     |
| `KYP_BLOCKED`             | 5    | The decision is `block`                              |
| `KYP_HOLD_PENDING`        | 5    | Held for a human. Only a later `allow` that supersedes it authorizes |
| `KYP_PAYMENT_MISMATCH`    | 6    | Payer, destination, amount, asset or rail differs    |
| `KYP_OFFER_MISMATCH`      | 7    | The offer held does not hash to `offerHash`          |
| `KYP_LEVEL_TOO_LOW`       | 8    | Below the relying party's minimum level              |
| `KYP_REPLAYED`            | 9    | The verdict id has already settled                   |

The vectors in `/vectors` fix the expected code for each case. `pnpm conformance` runs them
against the reference verifier, and `pnpm conformance -- --cmd "<command>"` against any other
implementation. The command is started once per vector, reads one JSON request on stdin and
writes one JSON answer on stdout:

```
{ "kind": "canonicalize", "input": <any JSON> }
  -> { "canonical": "<RFC 8785 text>", "sha256": "<lowercase hex of its UTF-8 bytes>" }

{ "kind": "verify", "verdict": <any JSON>, "context": {
    "now": "<RFC 3339 time to verify at>",
    "trustedKeys": ["<base64 evaluator key>"],
    "payment": { "payer": "<account>", "payee": "<destination account>",
                 "amount": { "value", "asset", "decimals" }, "rail": { "protocol", "network" } },
    "minLevel"?: 0 | 1 | 2,
    "offer"?: "<the offer held, as the text that was received>",
    "settledIds"?: ["<id of a verdict that already settled>"] } }
  -> { "ok": true, "decision": "allow" | "hold", "destination": "<account>" }
  or { "ok": false, "code": "KYP_…" }
```

A command answers every request with one of the codes above. A request it cannot read (not JSON,
an unknown `kind`, text that is not Unicode) is answered `{ "ok": false, "code": "KYP_MALFORMED" }`.

An implementation conforms to v0 when every vector passes. Three do today: the reference verifier
in TypeScript (`packages/kyp`), a second one in Python (`implementations/python`) and a third in
Rust (`implementations/rust`), each written from this document without sight of the others or of
the vectors. All three come from the same team.

The third implementer was asked to list every place where this document left a choice, and found
38 (`implementations/rust/NOTES.md`). Each was then put to the three verifiers. Where they
answered alike, the answer is now written above. Where they differed, in ten cases, this document
was made to say one thing and the implementations were changed to match: timestamps compared to
the nanosecond, year `0000`, an empty `v`, canonical base64, trust by text, the amount of the
payment presented, two rules of the incident report and the answer to an unreadable request. Every
point a vector can express is now fixed by one (`packages/kyp/scripts/edge-vectors.ts`); the two
that it cannot, a member name written twice and faults in the relying party's own input, are
stated in 4.4 and in this section. The three verifiers are compared on random documents on every
push.

`spec/schema/kyp-verdict-0.schema.json` is a JSON Schema (draft 2020-12) of the envelope and body
in section 4, with the consistency rules above that a schema can state. It is a convenience for
tooling and never a substitute for this section: a verdict that passes the schema is well formed,
not valid. Four rules of 4.1 and 4.3 compare two fields, need a calendar or look below JSON, and a
schema cannot state them: `expiresAt` later than `issuedAt`, no check type twice, a date that
exists, text that is Unicode. The schema also fixes `v` to this version, where a verifier reports
another `v` at step 2.

## 7. Transports and enforcement

### 7.1 MCP

An evaluator exposes a tool named `kyp_check_payment`. Input: payer, payee, amount, rail, the
payee's offer if any, and the task context the agent is acting under. Output: a verdict (4).
The tool never moves money.

On a rail where the evaluator's signature is part of the payment (7.3), the input may also carry
the authorization the agent signed. The evaluator then checks that it authorizes exactly the
payment described, sets `binding`, and returns the authorization with its signature added next to
an `allow`. It adds no signature to a `hold` or a `block`, and none to an authorization that
would stay valid after the verdict expires.

After a `hold` with `route: "human"`, the agent may ask again for the same payment with `review`
set to `hold.ref`. The answer is the operator's decision: a `hold` with the same `ref` while it is
pending, an `allow` with `supersedes` once approved, a `block` with `supersedes` once rejected.
An approval covers one payment: the evaluator MUST NOT issue a second `allow` for it. The
operator's decision MUST reach the evaluator by a channel the agent cannot use; an evaluator MUST
NOT expose approval as a tool of the server the agent calls.

### 7.2 x402 extension

KYP rides in the x402 v2 `extensions` map under the key `kyp`.

- A server that requires a verdict advertises, in `PaymentRequired.extensions.kyp.info`:
  `{ "required": true, "minLevel": 0, "evaluators": ["<key or id>", "…"] }`.
- A client attaches the verdict in `PaymentPayload.extensions.kyp.info.verdict`.
- A facilitator that implements KYP lists `kyp` in `GET /supported` and runs section 6 during
  `verify`.

`spec/schema/kyp-x402-extension-0.schema.json` is the JSON Schema of both shapes.

### 7.3 Stellar profile (provisional)

Target: OpenZeppelin `stellar-accounts` smart accounts (pinned to 0.8.0, itself experimental).
Reference policy contract: `contracts/kyp-policy`.

- The operator creates a context rule of type `CallContract(<asset contract>)` with two signers,
  the agent's session key and the evaluator's key, and attaches the KYP policy to it.
- The evaluator is a `Signer::External(<ed25519 verifier>, <public key>)`. For an `allow` it
  signs the account's auth digest: the SHA-256 of the XDR of
  `AuthDigestPreimage { account, signature_payload, context_rule_ids }`. That digest commits to
  the exact transfer (asset, payee, amount, nonce and expiration ledger), so the signature cannot
  be reused for another payment. `binding` is
  `{ "type": "stellar-auth", "payloadHash": "<hex of that digest>" }`.
- The policy rejects the transfer unless the evaluator is among the authenticated signers
  together with at least one other signer of the rule. Without the evaluator's signature the
  network rejects the payment; no off chain component has to be honest for the block to hold.
- The policy admits `transfer` only. `approve` and every other call fail, so the rule cannot
  be used to grant an allowance that sidesteps the check.
- The policy enforces a cap the evaluator cannot waive: each transfer is valued in USD with a
  SEP-40 oracle and rejected above the operator's cap. A missing or stale price rejects it.
- For a `hold` with `route: "escrow"`, the evaluator signs a transfer to `hold.account` instead
  of to the payee.
- The policy contract is shared by any number of accounts, has no admin and cannot be upgraded.

Compatibility with x402 facilitators (observed on Stellar testnet, 2026-12-10, against the
OpenZeppelin hosted facilitator, which verified and settled a payment from such an account):

- The policy MUST NOT emit an event while it enforces a payment. A facilitator simulates the
  payment and rejects it if any contract event other than the single token transfer appears.
  The record of enforcement is the transaction itself, whose authorization entry carries the
  evaluator's signature.
- The payer builds the transfer transaction itself and sends it as the x402 payload, because
  the stock x402 client signs for plain accounts only.
- A facilitator caps the fee it will pay. The first payment under each payment rule cost far more
  than the following ones (1,433,401 against 18,515 stroops for XLM, 791,621 against 18,757 for
  USDC) and exceeded that cap. The cause was not isolated; storage lifetime extension on first
  use is the likely one. An operator SHOULD make one self-paid payment under each rule before
  routing payments through a facilitator.
- A facilitator that does not implement KYP still rejects a payment the policy rejects, because
  its own simulation fails. Sent to the hosted facilitator anyway, a payment without the
  evaluator's signature and one above the cap were both refused at verify and at settle.
- The cap is valued by the oracle, so it is not a count of tokens: with USDC priced at 1.0006
  USD, a transfer of 5 USDC was rejected under a 5 USD cap and one of 4 USDC settled.

A facilitator that implements KYP (`apps/facilitator`) additionally requires the verdict, takes
the payer, payee, amount and token from the transaction itself, and requires
`binding.payloadHash` to equal the auth digest of the payer's authorization entry. It adds the
codes `KYP_VERDICT_MISSING`, `KYP_UNSUPPORTED_TRANSACTION` and `KYP_BINDING_MISMATCH`.

### 7.4 Other profiles

EVM (smart accounts with a co-signer module) and fiat rails (the verdict is checked by the payment
gateway before capture) are in scope and not yet specified.

### 7.5 MPP profile, Stellar charge (provisional)

The Machine Payments Protocol has no facilitator: the payee issues a challenge, the payer signs
a SEP-41 `transfer` and the payee broadcasts it. The verdict is checked by the two parties that
remain.

- `rail.protocol` is `mpp`. `rail.network` is the CAIP-2 id in the challenge's
  `request.methodDetails.network`.
- The payer's agent asks for a verdict when it receives the challenge and before it creates the
  credential. The offer it sends is the challenge's `request` object as JSON text; `offerHash`
  binds the verdict to it. It MUST NOT sign without a verified `allow`.
- The verdict travels in the `KYP-Verdict` request header, as the base64url of its JSON, on the
  request that carries the `Authorization: Payment` credential.
- A payee that requires a verdict reads the transaction in the credential before it verifies or
  broadcasts it. It takes payer, destination, amount and token from that transaction, never
  from the header, and runs section 6 with them. It refuses a credential whose transaction is
  not a single SEP-41 `transfer`, and a push-mode credential, which was broadcast before the
  payee could refuse it. It adds the codes `KYP_VERDICT_MISSING`, `KYP_VERDICT_UNREADABLE`,
  `KYP_PAYMENT_UNREADABLE` and `KYP_PUSH_UNSUPPORTED`.
- The payee marks the verdict as settled (step 9) when it lets the payment through.

This profile is weaker than 7.3: the payer is an ordinary account and no contract checks the
verdict, so a payer that skips the evaluator and a payee that does not ask for a verdict are
stopped by nothing. It is provisional for that reason, and because the offer is the request as
parsed by the client rather than the bytes of the challenge header. Session (channel) payments
are not specified.

## 8. Settlement record

After settlement, any party MAY issue a record `kyp-settlement-0` in the same envelope, with body
`{ v, verdictHash, txRef, rail, amount, payee, at, issuer }`. It asserts that the transaction
`txRef` matches the verdict: same payee, amount not above the approved amount, settled before
`expiresAt`. This closes the loop from verdict to receipt and is what an auditor reads.

### 8.1 Incident report (provisional)

A verdict speaks about one payment. An evaluator that keeps a record of what a payer attempted
can also speak about the payer: what it had to stop, and whether it treats that payer normally,
watches it, or has stopped it. The incident report is that statement in a form a third party can
check without reaching the evaluator: a store deciding whether to serve an agent, an auditor, or
another evaluator taking over.

It uses the verdict's envelope, `{ body, hash, signature }`, with this body:

```json
{
  "v": "kyp-incidents-0",
  "evaluator": { "id": "https://evaluator.example", "alg": "ed25519", "key": "<base64>" },
  "issuedAt": "2026-12-26T15:00:00Z",
  "payer": "<CAIP-10 account>",
  "posture": { "state": "watch", "count": 2 },
  "rule": { "watchAfter": 2, "stopAfter": 4, "windowMinutes": 60 },
  "incidents": [
    { "id": "inc-1", "at": "2026-12-26T14:10:00Z", "code": "ABOVE_PAYMENT_CAP", "kind": "stopped",
      "counts": true, "payee": "<account>", "asset": "<asset>", "amount": "80000000",
      "verdict": "<hash of the verdict issued for that request>" }
  ]
}
```

- `posture.state` is `normal`, `watch` or `stopped`; `count` is how many incidents count inside
  the rule's window ending at `issuedAt`. `stoppedAt` is present exactly when the state is
  `stopped`, and is not later than `issuedAt`. A stop outlasts the window that caused it, so a
  stopped payer may show a `count` below `stopAfter`.
- `rule` is the evaluator's rule: how many counted incidents inside `windowMinutes` put a payer
  under watch and then stop it. Its three numbers are integers of at least 1, and `stopAfter` is
  not below `watchAfter`. Absent, the evaluator records incidents and the posture is always
  `normal`, whatever the count.
- `incidents` are listed oldest first. `kind` is `stopped` (a payment the evaluator refused) or
  `deviation` (the agent did something other than what was approved). `counts` says whether the
  incident counts toward the posture. `label` is the owner's word, `confirmed` or `dismissed`; a
  dismissed incident never counts. `verdict`, when present, is the `hash` of the verdict issued
  for that request, so a party that holds the verdict can match the two.
- Amounts are integers written as strings, in the smallest unit of the asset, as `value` in 4.7.
  Unknown fields are rejected, as in a verdict: a report carries no free text. For that reason
  `code` is stricter here than in a verdict: an upper case letter followed by upper case letters,
  digits and underscores.
- Timestamps, text, keys, `hash` and `signature` follow the rules of section 4.

```
hash      = sha256( JCS(body) )                       lowercase hex
signature = Sign( "kyp-incidents-0" ‖ LF ‖ hash )     base64
```

The prefix is the version tag of the document. A signature over a report therefore never
verifies as a verdict, and a verdict's never as a report, although the same key signs both.

A relying party verifies in this order and stops at the first failure:

1. The envelope and the body are well formed, else `KYP_MALFORMED`.
2. `v` is `kyp-incidents-0`, else `KYP_UNSUPPORTED_VERSION`.
3. The body is consistent, else `KYP_INCONSISTENT`: no incident id twice, incidents oldest
   first and none later than `issuedAt`, no dismissed incident that counts, `posture.count` not
   above the incidents that count, `stoppedAt` exactly when stopped and not later than `issuedAt`,
   `stopAfter` not below `watchAfter`, no `watch` or `stopped` without a rule, `watch` only from
   `watchAfter` incidents and `normal` only below it.
4. `hash` is the SHA-256 of the canonical body, else `KYP_HASH_MISMATCH`.
5. `evaluator.key` is on the relying party's own list, else `KYP_UNTRUSTED_EVALUATOR`.
6. The signature verifies, else `KYP_BAD_SIGNATURE`.
7. `issuedAt` is not in the future beyond the clock skew of section 6, else `KYP_NOT_YET_VALID`.
8. When the relying party sets a maximum age, the report is not older, else `KYP_EXPIRED`.
9. When the relying party names a payer, the report is about it, else `KYP_PAYMENT_MISMATCH`.

The order differs from a verdict's in one place: here the version is asked at step 2, before
consistency and the hash, so a report of another version that is well formed by these rules is
`KYP_UNSUPPORTED_VERSION` even when it contradicts itself or its hash is wrong.

Step 3 is exactly that list. Oldest first means no incident earlier than the one before it: two
at the same instant are in order, and one dated exactly at `issuedAt` is allowed. No clock skew
applies inside a report. A verifier does not recompute the window: it checks that `count` is not
above all the incidents that count, not that it equals those inside `windowMinutes`. `watch` has
no upper side in v0: a payer under watch may show `stopAfter` incidents or more. A report is too
old at step 8 when `now` minus `issuedAt` is more than the maximum age, with no skew: a report
exactly that old passes.

What a report proves and what it does not:

- It proves that the evaluator holding that key recorded these incidents and treated the payer
  this way at `issuedAt`. A report cannot be altered, and one payer's cannot be passed as
  another's.
- It does not prove completeness. An evaluator can leave incidents out, and nothing in v0 lets a
  third party notice: there is no chain between reports. Whoever relies on a report relies on
  the evaluator, as it does for a verdict.
- It only covers what reached the evaluator. An agent that pays without asking leaves nothing
  here; what stops that agent is the enforcement of section 7.
- The posture is the output of a fixed rule over recorded incidents and the owner's labels. No
  model is involved.

Conformance vectors are in `vectors/kyp-incidents-0.json`. The reference implementation is
`signIncidentReport` and `verifyIncidentReport` in the TypeScript package, and the Python
verifier reads reports too (`verify-report`). The shape is published as a JSON Schema,
`spec/schema/kyp-incidents-0.schema.json`. The three verifiers pass the vectors and are compared
on random reports on every push. For reports the Python verifier was written by the author of the
reference, after this section: it is a second implementation, not an independent reading. The
Rust one was written from this section alone.

## 9. Security considerations

- **Evaluator compromise.** A stolen evaluator key can approve anything the on chain policy does
  not cap. Operators SHOULD keep hard caps in the account itself and rotate evaluator keys.
- **Evaluator and agent in one process.** If the model can reach the evaluator key, every result
  is meaningless. The evaluator MUST run where the agent's model cannot execute code.
- **Replay.** Binding to payer, payee, amount and expiry, plus step 9 of section 6, bounds replay
  to one identical payment inside the validity window. The `binding` field removes that too.
- **Privacy.** A verdict reveals payer, payee and amount to whoever holds it. Task context given to
  the evaluator MUST NOT be copied into the verdict.
- **Availability.** An evaluator that is down blocks payments by design. Operators choose whether
  a second evaluator may sign.
- **What a verdict is not.** It is not proof that the payee is honest, and not a guarantee against
  loss. It is a signed statement of which checks ran and what they concluded.

### 9.1 Threats and the control that answers each

Each row names who stops the attack and the code a party sees. "Verifier" is section 6,
"evaluator" the reference evaluator (`apps/evaluator-mcp`), "facilitator" the reference x402
facilitator (`apps/facilitator`) and "account" the Stellar profile (7.3). The rows marked
*testnet* were exercised end to end with a real agent on 2026-12-18 (`examples/agent-mcp`); the
others by the conformance vectors or the unit tests of the component named.

| Threat | Control | Stopped by | Code |
| ------ | ------- | ---------- | ---- |
| The agent is talked into paying a payee the operator never chose (prompt injection in a listing) | Payee allow list in the operator's policy | Evaluator | `PAYEE_NOT_ALLOWED` *testnet* |
| The agent describes one payment to the evaluator and signs another | The evaluator reads the signed authorization, not the description | Evaluator | `AUTHORIZATION_DIFFERS_FROM_PAYMENT` *testnet* |
| The agent pays without asking the evaluator, at a payee that requires nothing | The account needs the evaluator's signature on the transfer | Account | Transaction rejected (`EvaluatorSignatureMissing`) *testnet* |
| The agent pays without a verdict at a payee that requires one | The facilitator refuses to verify or settle | Facilitator | `KYP_VERDICT_MISSING` *testnet* |
| A verdict is edited after signing (amount, payee, decision) | Hash of the canonical body, then the signature over it | Verifier | `KYP_HASH_MISMATCH`, `KYP_BAD_SIGNATURE` |
| Someone other than the trusted evaluator signs a verdict, or a verdict names a trusted key it was not signed with | Trust comes from the relying party's own key list | Verifier | `KYP_UNTRUSTED_EVALUATOR`, `KYP_BAD_SIGNATURE` |
| A valid `allow` is presented for another payer, payee, amount, asset or network | Comparison with the payment actually presented | Verifier | `KYP_PAYMENT_MISMATCH` |
| A valid `allow` is attached to a different transaction for the same payment | `binding.payloadHash` equals the auth digest of the transaction | Facilitator, account | `KYP_BINDING_MISMATCH`; on chain the signature does not verify |
| A verdict is used twice, or after it expired | Verdict ids already settled; `expiresAt` with 60 seconds of skew | Verifier | `KYP_REPLAYED`, `KYP_EXPIRED` |
| The payee raises the price between the quote and the payment | `offerHash` and the `offer.match` check | Evaluator, verifier | `PAYMENT_DIFFERS_FROM_OFFER`, `KYP_OFFER_MISMATCH` |
| A `block` or a `hold` for a person is presented as permission | Only `allow`, or `hold` to its escrow account, authorizes | Verifier | `KYP_BLOCKED`, `KYP_HOLD_PENDING` |
| A held payment is redirected from the escrow to the payee | Under an escrow hold the only destination is `hold.account` | Verifier | `KYP_PAYMENT_MISMATCH` |
| The agent approves its own held payment | The operator's decision arrives by a channel that is not a tool of the server the agent calls (7.1) | Evaluator | No such tool exists |
| An approval is used for another payment, twice, or after it lapsed | An approval covers one payment, once, for a limited time | Evaluator | `REVIEW_DIFFERS`, `REVIEW_ALREADY_USED`, `REVIEW_EXPIRED` |
| The evaluator's signature outlives its verdict | No co-signature on an authorization that expires after the verdict | Evaluator | `AUTHORIZATION_OUTLIVES_VERDICT` |
| The evaluator key is stolen, or the evaluator approves too much | A cap in the account that the evaluator cannot waive, valued by an oracle | Account | Transaction rejected (`CapExceeded`, `StalePrice`, `PriceUnavailable`) |
| The agent uses its rule for something other than a transfer (an allowance) | The policy admits `transfer` only | Account | Transaction rejected (`OnlyTransferAllowed`) |
| The evaluator signs a transfer alone | The policy needs a second signer of the rule | Account | Transaction rejected (`AgentSignatureMissing`) |
| A verdict claims a level whose checks it does not list, or allows with a failed check | Consistency rules before step 1 of section 6 | Verifier | `KYP_INCONSISTENT` |

What v0 does not answer, stated so that nobody relies on it:

- **A payee on the allow list that is itself dishonest.** Level 0 checks that the payment is the
  one the operator's policy permits, not that the payee delivers. That is `payee.verify` (level 1)
  and it has no reference implementation yet.
- **Many payments, each under the cap.** The cap of the Stellar profile is per payment. With a
  stolen evaluator key and a compromised agent, an account can be drained one capped payment at a
  time until the operator removes the rule. A cap per period is not in the reference policy
  contract; on testnet the reference deployment adds one with a second policy on the same rule.
- **The oracle.** The cap is as good as the price feed the operator chose. A feed that reports a
  lower price raises the cap in practice; a feed that stops reporting stops payments.
- **An agent that can read the evaluator's key, files or output.** Nothing in this protocol
  survives that (the second bullet of this section).
- **Loss of the operator's own key.** Out of scope: it is the account's root of authority.

## 10. Relationship to other work

- **x402.** KYP is carried as an extension (7.2). The existing `offer-receipt` extension is signed
  by the server; a KYP verdict is signed by a third party and precedes payment.
- **AP2 and Verifiable Intent.** Mandates prove what the human authorized. A verdict states
  whether one concrete payment is sound under that authorization. `mandateRef` links the two.
- **Know Your Agent.** Identity of the agent is out of scope and complementary.
- **Other verdict formats.** Where an existing format already carries a signed allow or deny, a
  mapping to KYP fields is preferable to a competing token. Contributions are welcome.

## 11. Versioning

`v` changes when a verifier written for the previous version would accept something it should
reject, or reject something it should accept. v0 makes no compatibility promise.
