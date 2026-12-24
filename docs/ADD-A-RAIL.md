# Add a rail

A rail is a way of paying: x402, MPP, a wallet's own API, a card network. The KYP verdict does
not know about any of them. It says who pays whom, how much, and over which rail, and it is
signed. Putting KYP on a new rail means answering four questions about that rail, and writing
the small amount of code that follows from the answers.

This guide uses [`packages/mpp`](../packages/mpp/README.md) as its worked case: KYP on MPP
(Machine Payments Protocol, Stellar charge) was added in one day, on 2026-12-22, without touching
the verdict, the verifier or the evaluator's rules.

Spanish: [ADD-A-RAIL.es.md](ADD-A-RAIL.es.md).

## The four questions

### 1. How does a payment on this rail become a KYP payment?

The evaluator is asked about `payer`, `payee`, `amount` and `rail`. Write one function that
builds those from what the rail gives the payer before it pays.

- Accounts are CAIP-10 (`stellar:testnet:G...`), assets CAIP-19, or `iso4217:CODE` on fiat rails.
- `amount.value` is an integer string in the asset's smallest unit, with the decimals the asset
  has on that network. If the rail quotes "1.50", convert exactly or refuse: never round.
- `rail` is `{ protocol: "<your rail's name>", network }`. The name is yours to choose; it has to
  be the same on both sides.

On MPP that function is `mppPayment`: it reads the challenge's `request` (`amount`, `currency`,
`recipient`, `methodDetails.network`) and returns the payment to ask about. About 25 lines.

### 2. What is the offer, as text?

If the payee states its price before the payment, the verdict can be bound to that statement:
the evaluator hashes the offer text (`offerHash`) and the payee refuses a verdict issued for
another offer. Decide which bytes are "the offer" and use the same ones on both sides.

On x402 it is the `PaymentRequired` the payee sent. On MPP it is the challenge's `request` object as JSON
text. An evaluator that should also check the payment against the offer needs to read your
format: the reference evaluator reads x402 and MPP offers and answers `OFFER_FORMAT_UNSUPPORTED`
for others (`offerMatch` in [`apps/evaluator-mcp/src/check.ts`](../apps/evaluator-mcp/src/check.ts)).
A rail with no offer skips this question.

### 3. Where does the verdict travel?

The payer has a verdict and the payee, or whatever settles, has to receive it with the payment.
Find the place the rail leaves for extra data.

| Rail | Where the verdict goes |
| ---- | ---------------------- |
| x402 | The `extensions.kyp` member of the payment payload (specification 7.2) |
| MPP | The `KYP-Verdict` request header, base64url of the verdict's JSON (specification 7.5) |
| A wallet API | A field of the withdrawal request, or the body sent to a gate in front of the wallet |

### 4. Who refuses a payment with no verdict, and what do they read?

This is the question that decides how strong the result is. Someone other than the agent has to
stand between the signature and the money, and refuse. That party must read the payment from
**the thing that will actually move money**, never from what the agent says about it:

- On x402 with a Stellar smart account, the account's own policy contract refuses a transfer the
  evaluator did not co-sign. The chain enforces it (specification 7.3). This is the strongest form.
- On x402 in general, the facilitator verifies the verdict against the signed transfer before it
  settles ([`apps/facilitator`](../apps/facilitator/README.md)).
- On MPP there is no facilitator, so the payee does it: `createChargeGate` decodes the signed
  transaction in the credential, takes payer, destination, amount and token from it, and runs
  `verifyVerdict` with those.
- On a custodial wallet, a gate that holds the wallet's credential pays only what a valid verdict
  allows ([`apps/fystack-gate`](../apps/fystack-gate)).

Then call `verifyVerdict` from `kyp-protocol` with the payment you read and the evaluator keys
you trust, and remember which verdict ids you have let through (`hasSettled`), so that one
verdict pays once.

## What to write

| Piece | On MPP | Size |
| ----- | ------ | ---- |
| Payment mapping | `mppPayment` | about 25 lines |
| Payer side: ask before signing, attach the verdict | `kypMppClient` (`onChallenge`, `fetch`) | about 90 lines |
| Read the payment out of the signed artifact | `readTransfer` | about 70 lines |
| Payee side: refuse without a matching verdict | `createChargeGate`, `requireVerdict` | about 75 lines |
| Offer reader in the evaluator, if you want offer checks | `offerMatch` | about 15 lines |
| Tests, including every way of paying around it | `packages/mpp/test` | 116 tests |
| A run that settles real test money | `pnpm demo:mpp` | 13 checks on Stellar testnet |

Typed errors for every refusal (`{ code, message, hint }`), so an agent can reason about why it
was refused. Add your own codes for the failures only your rail has: MPP added
`KYP_VERDICT_MISSING`, `KYP_VERDICT_UNREADABLE`, `KYP_PAYMENT_UNREADABLE` and `KYP_PUSH_UNSUPPORTED`.

## The ways around it, as tests

A rail is not done when the allowed payment goes through. It is done when these do not:

1. A signed payment with no verdict.
2. A verdict that already paid once, sent again.
3. A valid verdict for a smaller amount, attached to a larger payment.
4. A valid verdict for another payee, another payer, another asset or another network.
5. A verdict signed by a key the payee does not trust.
6. An expired verdict, and a `hold` or `block` verdict presented as if it allowed.
7. The evaluator unreachable: the agent must not pay.
8. A payment the gate cannot read (wrong shape, several operations, a fee bump): refuse, do not guess.
9. Any mode of the rail where the money moves before the gate sees it: refuse it by name, as MPP's
   push mode is refused.

`pnpm demo:mpp` runs 1, 2, 3 and 7 against Stellar testnet and checks on the ledger that no
money moved; the unit tests cover the rest.

## Say how strong it is

State plainly, in the profile you write, who enforces the verdict on your rail and what stops
nothing. Section 7.5 says of MPP that it is weaker than the Stellar smart account profile: no
contract checks the verdict, so a payer that skips the evaluator and a payee that does not ask
for one are stopped by nothing. A profile that overstates this is worse than no profile.

Mark a new profile as provisional until someone outside the project has implemented it.

## Checklist

- [ ] Payment mapping, exact integer amounts, CAIP ids
- [ ] The offer text defined, the same on both sides
- [ ] The verdict's place on the wire
- [ ] A gate that reads the payment from the signed artifact, not from the agent
- [ ] `verifyVerdict` with trusted keys, and a record of settled verdict ids
- [ ] The nine ways around it as tests
- [ ] A run on a test network with transaction hashes
- [ ] A profile section for the specification that says who enforces and what does not
- [ ] Testnet and mainnet steps, and what a payment costs, in the package's README
