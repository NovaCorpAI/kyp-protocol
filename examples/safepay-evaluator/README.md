# A level 2 evaluator that asks SafePay

KYP's own evaluator works at level 0: who is paid and how much. This example is a second
evaluator that reaches level 2 (spec 5) by asking [SafePay](https://safepay.agentposhq.com)
about what level 0 cannot see: whether the merchant is who it claims to be, and whether the
payment serves the task the agent was given.

In plain words: the owner's list and cap decide first. What passes is put to SafePay. SafePay's
signed answer becomes part of a normal KYP verdict, so the wallet, the store and the account
check it exactly as they check any other.

**SafePay is an earlier product of the same team as KYP** (public, MIT, built in November
2026, before this hackathon). It is used here as published and is not part of the work done in
the submission period. What was written in the period is this connector and this evaluator.

## Run it

```bash
pnpm check:safepay          # against a local stand-in: no account, no network
pnpm --filter kyp-safepay-evaluator-example test    # 64 tests
```

```
ok    1 USDC to the store the owner listed, for the task given: allow, level 2
ok    1 USDC to a listed payee SafePay cannot verify: hold MERCHANT_NOT_VERIFIED
ok    1 USDC to the store, for something the owner never asked: block INTENT_NOT_MATCHED
ok    1 USDC to an account the owner did not list: block PAYEE_NOT_ALLOWED
ok    8 USDC to the store: above the owner's cap: block ABOVE_PAYMENT_CAP
ok    1 USDC with no word on what it is for: block CONTEXT_REQUIRED
ok    1.0000001 USDC: a fraction of a cent SafePay cannot judge: block AMOUNT_NOT_REPRESENTABLE
ok    the same first payment, with SafePay's signature forged: block SAFEPAY_ATTESTATION_INVALID
ok    the same first payment, with SafePay down: block SAFEPAY_UNREACHABLE
```

**The stand-in is not SafePay.** It copies SafePay's wire format and the way it signs (from
`safepay/connector.py` and `safepay/receipt.py`), with a throwaway key, and answers by three
fixed rules. It proves the connector verifies what it receives; it says nothing about how well
SafePay judges. For that, run it against SafePay itself:

```bash
SAFEPAY_AGENT_KEY_FILE=/path/to/safepay.key node check.ts --live
```

The agent key comes from <https://safepay.agentposhq.com/connect>. Keep it in a file outside
the repository; it is read from that file and never printed.

## What the connector checks before believing SafePay

1. The attestation is signed by the key the owner pinned (SafePay's published key by default).
2. Its hash is the hash of its body, computed the way SafePay computes it.
3. It names the same amount in cents, the same currency and the same payee that were asked.
4. Its verdict is the one the answer claims, it moved no money, and it has not expired.

If any of these fails, or SafePay does not answer, the verdict is a **block** with a code that
says why (`SAFEPAY_UNREACHABLE`, `SAFEPAY_REFUSED`, `SAFEPAY_MALFORMED`,
`SAFEPAY_ATTESTATION_INVALID`, `SAFEPAY_ATTESTATION_MISMATCH`). The level stays 0: the verdict
never claims a check that did not run.

## Costs and limits, before using it

- **Every question costs SafePay a web search and a model call:** USD 0.003 to 0.009 per
  decision by SafePay's own measurement. Level 0 runs first so refused payments cost nothing.
- **Availability:** while SafePay is down, this evaluator blocks every payment.
- **Whole cents only.** SafePay works in cents. An amount with a fraction of a cent is refused,
  never rounded.
- **A hold is not resolved here.** The verdict carries SafePay's check id as its reference; the
  approval and the superseding verdict of `kyp-evaluator` are not wired to this example.
- **SafePay's own state is sandbox only** and it has no customers; see its README.
- **Run against SafePay itself on 2026-12-26** (`node check.ts --live`), with this result: the
  evaluator reached the service, and the signed attestation of every answer verified against the
  published key. The first run got `block` on the three payments SafePay decides, because
  SafePay's rules allowed only `USD`; SafePay, a product of the same team, then added `USDC` to
  its rules and repaired its intent check. The second run, the same day, gave: `allow` at level 2
  for the listed store and the task given, `hold MERCHANT_NOT_VERIFIED` for a payee SafePay could
  not verify, and `hold INTENT_NOT_MATCHED` for a purchase the owner never asked for. SafePay
  decides those three with a web lookup and a language model, so another run can answer
  differently; the check prints them as `seen`, not as `ok`.

## Files

| File | What it is |
| --- | --- |
| `safepay.ts` | The connector: ask, verify the attestation, map to KYP checks |
| `decide.ts` | The evaluator's decision: level 0, then SafePay, fail closed |
| `evaluator.ts` | The MCP server that answers `kyp_check_payment` |
| `stand-in.ts` | The local stand-in for SafePay |
| `check.ts` | Questions the evaluator through `kyp-agent` |
